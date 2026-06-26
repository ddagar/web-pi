# CLAUDE.md

Context for working on **Web-Pi** — a Pi-style (pi.dev) minimal, provider-agnostic AI agent shipped as a **Chrome Manifest V3 extension**. The agent lives in the side panel, acts on web pages via allowlisted primitives, and writes its own tools at runtime.

Keep the core minimal. Match Pi's philosophy: small harness, self-extension, hot reload, "adapt to the user's workflow." Prefer empowering the agent (prompt + a primitive) over baking features into core.

## Commands

```bash
npm install            # also runs `wxt prepare` (generates .wxt types, incl. chrome globals)
npm run dev            # WXT dev server + HMR, opens a Chrome dev profile
npm run build          # production build → .output/chrome-mv3
npm run zip            # → .output/web-pi-<version>-chrome.zip
npx tsc --noEmit       # typecheck (must be 0 errors before declaring done)
```

**Always verify with `npx tsc --noEmit` AND `npm run build`** — Vite/WXT bundles even with type errors, so the build passing alone is not enough. There is no test suite yet; verification is typecheck + build + manual reload in `chrome://extensions`.

After source changes, the loaded extension needs a **reload** (↻ on the card at `chrome://extensions`), or use `npm run dev` for HMR. Settings and generated tools persist across reloads (they live in `chrome.storage`).

## Hard MV3 constraints (the source of most design decisions)

1. **No `eval` / no remote code** in normal extension pages (background, content, panel). Agent-generated tool code therefore runs only in a **CSP-exempt sandboxed iframe** (`entrypoints/sandbox/`), declared in `wxt.config.ts` under `sandbox.pages` + `content_security_policy.sandbox`.
2. **The service worker has no DOM**, so it can't host that iframe. An **offscreen document** (`entrypoints/offscreen/`) hosts it. Hence the RPC chain (below).
3. **SW event listeners must be registered synchronously at module load** (top level), because the worker is killed and restarted. See `sandbox-bridge.ts`'s `chrome.runtime.onMessage` and `background.ts`'s `chrome.tabs.onRemoved`.

## Architecture & message flows

```
Side panel UI ──chrome.runtime port "web-pi"── Background SW (orchestrator)
                                                 │
        DOM primitives ──chrome.tabs.sendMessage──► Content script (all_urls)
                                                 │
   Generated-tool exec ──chrome.runtime.sendMessage──► Offscreen doc ──postMessage──► Sandbox iframe
```

- **Panel ⇄ background**: a `chrome.runtime` port named `PORT_NAME`, exchanging `PanelToBg` / `BgToPanel` messages (typed in `src/core/types.ts`). The panel sends `user_message`/`slash`/`set_settings`/`get_state`/`abort`; the background streams back `assistant_delta`/`tool_call`/`tool_result`/`state`/`turn_done`/`notice`/`error`.
- **DOM primitives** (`read_page`, `query`, `click`, `fill`, `extract`, `scroll`, `wait_for`) run in the **content script**: background does `chrome.tabs.sendMessage(tabId, { type: 'web-pi:primitive', primitive, args })`.
- **Browser primitives** (`navigate`, `open_tab`, `list_tabs`, `close_tab`, `close_temp_tabs`, `screenshot`, `http_fetch`) run directly in the background via `chrome.*`.
- **Generated tools** run untrusted in the sandbox iframe and may ONLY call the primitive allowlist via `host.<primitive>(args)`. The RPC routing uses a `target` field (`'offscreen'` / `'background'`) to disambiguate, and `execId` / `callId` to correlate. Entry point: `runGeneratedTool()` in `src/core/sandbox-bridge.ts`.

## File map

```
wxt.config.ts                 MV3 manifest: sidePanel, sandbox, offscreen, host perms, CSP
entrypoints/
  background.ts               orchestrator: port handling, agent-turn host, settings, tab-registry sync
  content.ts                  DOM primitive executor (defineContentScript, <all_urls>)
  sidepanel/{index.html,main.ts,style.css}   the chat UI (vanilla TS, no framework)
  options/{index.html,main.ts,style.css}     full-page manager (skills/commands/hooks/providers/instructions/keybindings/compaction)
  offscreen/{index.html,main.ts}             hosts the sandbox iframe; dumb relay
  sandbox/{index.html,main.ts}               runs generated tool code (AsyncFunction)
src/core/
  types.ts                    SHARED CONTRACT — all cross-module types & the port protocol
  constants.ts                PORT_NAME, STORAGE_KEYS, PRIMITIVES, MAX_AGENT_STEPS, DEFAULT_SYSTEM_PROMPT, DEFAULT_COMPACTION
  agent.ts                    runAgentTurn({...,system?}): stream → accumulate tool calls → execute → loop; uses resolveProvider; defs() recomputed each step
  session.ts                  tree-structured sessions (+ rolling compaction summary)
  compaction.ts               estimateTokens + prepareTurnMessages (one-shot summarize near the window)
  skills.ts                   skill store + matchSkills + buildSystemPrompt (progressive disclosure)
  commands.ts / hooks.ts      custom-command + lifecycle-hook stores (+ runHooks)
  mentions.ts                 parse/resolve @active, @tab:<id>, @url:<...>
  providers/                  anthropic, openai, gemini, deepseek, openai-compatible, index (resolveProvider), registry (MODEL_REGISTRY)
  tools/builtins.ts           BUILTIN_DEFS + runPrimitive() + agent-opened tab registry
  tools/create-tool.ts        CREATE_TOOL_DEF + buildGeneratedTool() (validation)
  tools/meta-tools.ts         META_TOOL_DEFS + buildSkill/buildCommand/buildHook (use_skill/create_skill/create_command/create_hook)
  tools/registry.ts           ToolRegistry: defs/summaries/execute, activateSkill, persist
  sandbox-bridge.ts           background side of the offscreen/sandbox RPC
src/ui/                       dom, markdown, messages (MessagesView), popup, settings
```

## Subsystems (browser-native reinterpretations of Pi concepts)

- **Compaction**: `background.runUserTurn` calls `prepareTurnMessages(session, settings)` which, near `compaction.contextTokens`, summarizes old turns via one `resolveProvider` LLM call and stores a rolling summary on the Session. Sent messages become `[summary, …recent]`; the full tree is untouched.
- **Skills**: stored packages of instructions + bundled tools. The system prompt lists only name+description (progressive disclosure); full instructions/tools load on `use_skill` or when the active URL matches `autoUrlPattern` (background calls `registry.activateSkill`). `buildSystemPrompt` assembles base → global instructions → site instructions → skills index → active-skill instructions → hook injections.
- **Commands**: `/name` → `expandCommand(template, $ARGS)` → a normal turn. Checked first in `handleSlash`.
- **Hooks**: `runHooks(event, text)` returns `{injections, notices}` — inject context into the next turn or post a notice. **Never autonomous** (no turn is started by a hook). Navigation hooks stage injections in `pendingNavInjections`.
- **Providers**: `Settings.activeProvider` is a builtin `ProviderId` *or* `custom:<id>`. `resolveProvider(settings)` returns `{adapter, model, apiKey, baseURL}` (custom → openai-compatible adapter). `MODEL_REGISTRY` is the `models.json` analog.
- **Self-authoring**: the agent creates skills/commands/hooks via the meta-tools; the options page edits the same `chrome.storage` keys; `storage.onChanged` in background hot-syncs both directions.

## Conventions

- **`src/core/types.ts` and `constants.ts` are the contract.** Import from them; do not redefine or rename their types. Changing a shared type means updating every consumer.
- **Imports** use the `@/` alias = project root, e.g. `import { ChatMessage } from '@/src/core/types'`. Relative imports only within the same dir.
- **UI is vanilla TS, no framework**, no external runtime deps. Build DOM with the `el()` helper in `src/ui/dom.ts`. Keep it that way (minimalism).
- **Strict TS** with `noUncheckedIndexedAccess`. Use the `chrome.*` global (typed via `@types/chrome`). `crypto.randomUUID()` / `Date.now()` are fine in extension runtime code.
- Provider adapters implement `ProviderAdapter.stream(req) → AsyncIterable<StreamDelta>` and normalize each API into the same `{text|tool_call|tool_call_done|done|error}` delta shape.

## How to extend

- **Add a provider**: create `src/core/providers/<id>.ts` exporting a `ProviderAdapter`; register it in `providers/index.ts` (`PROVIDERS`); add the id to `ProviderId` in `types.ts`. `PROVIDER_LIST`, settings UI, and `/model` pick it up automatically. (DeepSeek is the simplest example — it reuses `streamOpenAI`.)
- **Add a primitive**: add the name to `PRIMITIVES` in `constants.ts`; add a `ToolDef` to `BUILTIN_DEFS` and a `case` in `runPrimitive()` (`builtins.ts`); if it's DOM-side, also add it to `DOM_PRIMITIVES` and handle it in `content.ts`. Generated tools get `host.<name>` automatically.
- **Add a slash command**: handle it in `background.ts` `handleSlash()`, and add a hint entry in `sidepanel/main.ts`.
- **Change agent behavior**: edit `DEFAULT_SYSTEM_PROMPT` in `constants.ts` (the agent is intentionally proactive). `MAX_AGENT_STEPS` caps a turn.

## Gotchas (bugs found here before)

- **`toolCallId` must round-trip**: provider tool-call `id` → `ToolCall.id` → `ToolResult.toolCallId` → tool message. Anthropic/OpenAI match results to calls by it. `registry.execute()` sets `toolCallId: call.id`.
- **`@active` sentinel**: `resolveMentions()` passes tabId `-1` for the active tab; the caller's `readPage` must map `-1` → active (background omits `tabId` so `runPrimitive` falls back). Don't pass `-1` to `chrome.tabs`.
- **Tab registry** lives in `chrome.storage.session` (ephemeral). `open_tab` marks tabs `temporary` by default; `close_temp_tabs` only closes those; `chrome.tabs.onRemoved` untracks user-closed tabs. Never close the user's tabs.
- **Settings forward-compat**: `loadSettings()` merges stored settings over `defaultSettings()` so newly added providers/fields always have a slot. Keep new `Settings` fields optional.
- **Sandbox is the only place `eval`/`AsyncFunction` is allowed.** Never try to run generated code in the background or content script.
- **`activeProvider` is a `string`** (builtin id or `custom:<id>`), so never index `Settings.providers` (a `Record<ProviderId, …>`) with it directly — go through `resolveProvider()`, or cast + guard for builtin-only paths.
- **Stores hot-sync via `storage.onChanged`** in background — meta-tools and the options page both write the same keys; don't add a parallel cache that can drift.
- **Hooks never start a turn** (decision): they only inject context or post notices. Keep it that way.
- **Options page opens via `chrome.tabs.create(getURL('options.html'))`**, not `openOptionsPage` (WXT sets `open_in_tab:false`).
