# Web-Pi

A **Pi-style minimal AI agent**, as a Chrome extension.

Inspired by [Pi](https://pi.dev/): *"Adapt the agent to your workflows, not the other way around."* Web-Pi is a tiny, provider-agnostic agent harness that lives in the browser side panel, acts on web pages, and can **write its own tools on the fly** to accomplish whatever you ask.

## Philosophy

- **Minimal & lightweight** — a small core, no bloat (~100 kB built).
- **Bring any LLM** — Anthropic, OpenAI, Google Gemini, DeepSeek, plus **unlimited custom OpenAI-compatible providers** (OpenRouter, Groq, local Ollama/llama.cpp, anything with a base URL) and a `models.json`-style **model registry**. API keys only; you stay provider-agnostic.
- **Proactive & self-extending** — the agent takes initiative and grows its own surface: it authors **tools** (`create_tool`), **skills** (`create_skill`), **commands** (`create_command`) and **hooks** (`create_hook`) on the fly, and they persist and hot-reload.
- **Skills (progressive capability packages)** — instructions + bundled tools, loaded only when relevant (on `use_skill` or when the page URL matches), so context stays lean. Plus **project instructions** (a global `AGENTS.md`-style doc and per-site overrides).
- **Never loses the thread** — **message compaction** auto-summarizes older turns as the conversation nears the context window.
- **Build your own integrations** — no MCP client in core (by design, like Pi); the agent wires up MCP servers and HTTP/JSON-RPC APIs itself via tools that call `http_fetch`.
- **Acts on pages** — a fixed allowlist of DOM/browser primitives (read, query, click, fill, extract, scroll, navigate, fetch, …).
- **`@` references** — mention any open tab or URL inline (`@active`, `@tab:<id>`, `@url:<...>`).
- **Tidy by default** — tracks the tabs it opens and closes its own scratch tabs, never touching yours.
- **Keyboard-driven** — configurable shortcuts (Esc abort, Ctrl/Cmd+K clear, Ctrl/Cmd+/ commands) and global browser commands.

## Architecture

```
┌─ Side Panel (vanilla TS UI) ─────────────────┐
│  chat · @-autocomplete · /commands ·         │
│  provider/model switcher · tool inspector    │
└──────────────┬───────────────────────────────┘
               │ runtime port "web-pi"
┌──────────────▼─ Background service worker ───┐
│  agent loop · provider adapters (streaming + │
│  tool-calling) · tool registry · @-resolver ·│
│  tree session store (chrome.storage.local)   │
└───┬───────────────────────┬──────────────────┘
    │ chrome.tabs.sendMessage │ chrome.runtime
┌───▼─ Content script ──┐ ┌──▼─ Offscreen doc ──┐
│ DOM primitives        │ │  hosts ↓            │
│ read/query/click/fill │ │ ┌─ Sandbox iframe ─┐│
│ extract/scroll/wait   │ │ │ agent-generated  ││
└───────────────────────┘ │ │ tool code (eval) ││
                          │ └──────────────────┘│
                          └─────────────────────┘
```

**Why the offscreen + sandbox iframe?** Manifest V3 forbids `eval`/remote code in extension pages, and a service worker has no DOM. So agent-generated code runs in a **sandboxed iframe** (CSP-exempt) hosted by an **offscreen document**. That code can *only* reach the allowlisted primitives via RPC back to the background — it never touches `chrome.*` directly. This is how Web-Pi "writes its own modules" while staying MV3-safe and contained.

### Layout

```
wxt.config.ts              MV3 manifest (sidePanel, sandbox, offscreen, host perms)
entrypoints/
  background.ts            orchestrator: port, agent loop host, primitive RPC, hooks, storage sync
  content.ts              DOM primitive executor (all_urls)
  sidepanel/              side-panel UI (index.html, main.ts, style.css)
  options/                full-page manager (skills/commands/hooks/providers/…)
  offscreen/              hosts the sandbox iframe
  sandbox/                runs untrusted generated tool code
src/core/
  types.ts constants.ts   shared contract + default system prompt
  agent.ts                think → tool-call → observe loop
  session.ts              tree-structured sessions
  compaction.ts           auto-summarize older turns near the context window
  skills.ts               skill store + system-prompt assembly (progressive disclosure)
  commands.ts hooks.ts    custom command + lifecycle hook stores
  mentions.ts             @-reference parsing/resolution
  providers/              anthropic · openai · gemini · deepseek · openai-compatible · index · registry
  tools/                  builtins (primitives) · create-tool · meta-tools · registry
  sandbox-bridge.ts       background ↔ offscreen ↔ sandbox RPC
src/ui/                    dom · markdown · messages · popup · settings
```

## Develop

Requirements: Node 18+.

```bash
npm install
npm run dev      # WXT dev server with HMR; auto-loads a dev profile
# or
npm run build    # production build → .output/chrome-mv3
```

### Load the built extension

1. `npm run build`
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** → select `.output/chrome-mv3`.
4. Click the Web-Pi toolbar icon to open the side panel.

> `npm run dev` already opens a Chrome instance with the extension loaded — use that for iterating.

## Use

1. Open the side panel, click **⚙ Settings**, choose a provider, paste your API key (and model / base URL if needed). Keys are stored in `chrome.storage.local`, never bundled or sent anywhere except the provider you choose.
2. Type a message. The agent streams its reply and calls tools as needed.
3. **Reference pages with `@`** — type `@` to pick an open tab (or `@active`, `@url:https://…`). The page's content is injected as context.
4. **Ask it to act** — e.g. *"extract every link on @active"* or *"fill the search box with 'pi agent' and click search"*.
5. **Let it build tools** — e.g. *"make a tool that returns all image alt-texts on the page, then run it."* The agent calls `create_tool`; it appears in the **⚒ Tool inspector** and persists.
6. **Connect an MCP server / API** — e.g. *"connect to the MCP server at `https://…` and list its tools."* The agent speaks MCP JSON-RPC over `http_fetch` (`initialize` → `tools/list` → `tools/call`) and exposes each remote capability as a native tool.
7. **Let it tidy up** — for multi-tab research it opens scratch tabs and closes them via `close_temp_tabs` when finished.

### Settings & the Manage page

Quick **⚙ Settings** (in the panel) covers per-provider **API key / model / base URL**, the **active provider**, a **system-prompt override**, **temperature**, and **Hide tool activity log**.

The **⊞ Manage** button opens a full-page tabbed manager (the options page) for the deeper surface:

| Tab | What you manage |
|---|---|
| **Providers & Models** | builtin providers + **custom OpenAI-compatible providers** (any base URL), with model suggestions from the registry |
| **Skills** | capability packages: name, description, instructions, optional auto-load URL pattern, enable/disable |
| **Commands** | custom `/slash` commands that expand a template (`$ARGS`) |
| **Hooks** | lifecycle hooks (on `user_message` / `turn_done` / `navigation`) that **inject context or notify — never run a turn on their own** |
| **Instructions** | global standing instructions (`AGENTS.md` analog) + per-site overrides |
| **Keybindings** | configurable in-panel shortcuts |
| **Compaction** | enable + context-window / keep-recent tuning |

Everything the agent authors (via `create_skill`/`create_command`/`create_hook`) shows up here, and edits here hot-sync into the running agent.

### Slash commands

| Command | Action |
|---|---|
| `/model <provider\|model>` | switch active provider, or set the active provider's model |
| `/tools` | list available tools |
| `/reload` | hot-reload generated tools |
| `/clear` | clear the conversation |
| `/tree` | session tree info |
| `/keys` | reminder to open Settings |
| `/<your-command>` | any custom command you (or the agent) defined — expands its template |

### Built-in primitives

`read_page` · `query` · `click` · `fill` · `extract` · `scroll` · `wait_for` · `navigate` · `open_tab` · `list_tabs` · `close_tab` · `close_temp_tabs` · `screenshot` · `http_fetch`

Generated tools are written as `async (args, host) => { … }` and may only call these via `host.<primitive>(args)` — e.g. `await host.query({ selector: 'a' })`.

## Security

- Agent-generated code is sandboxed and capability-limited to the primitive allowlist — no raw `chrome.*`, no arbitrary network except `http_fetch` (which respects host permissions).
- API keys live only in `chrome.storage.local`.
- `host_permissions` defaults to `<all_urls>` so the agent can act on any page; narrow this in `wxt.config.ts` if you prefer per-site grants.

## Status / deferred

v0.1 ships API-key auth (no OAuth), a stub `screenshot` primitive (returns a data URL), and a basic session tree. Provider defaults: `claude-sonnet-4-6`, `gpt-4o`, `gemini-2.0-flash`, `deepseek-chat` (DeepSeek-V3; or `deepseek-reasoner` for R1) — change them in Settings. DeepSeek is the default active provider and uses base URL `https://api.deepseek.com`.

Not yet (vs. Pi): **OAuth** provider auth (API keys only), and native adapters for non-OpenAI-compatible APIs beyond the five built in (use a custom OpenAI-compatible provider for the rest). Contributions welcome.

## License

MIT.
