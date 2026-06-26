// Web-Pi background service worker — the orchestrator that wires together the
// panel UI, the agent loop, the tool registry, sessions and settings.

import {
  DEFAULT_SYSTEM_PROMPT,
  PORT_NAME,
  STORAGE_KEYS,
} from '@/src/core/constants';
import type {
  BgToPanel,
  Mention,
  PanelToBg,
  ProviderId,
  Settings,
  ToolCall,
  ToolResult,
} from '@/src/core/types';
import { PROVIDER_LIST } from '@/src/core/providers';
import {
  appendMessage,
  loadSession,
  pathMessages,
  resetSession,
  saveSession,
} from '@/src/core/session';
import { resolveMentions } from '@/src/core/mentions';
import { ToolRegistry } from '@/src/core/tools/registry';
import {
  runPrimitive,
  untrackTab,
  type PrimitiveContext,
} from '@/src/core/tools/builtins';
import { runAgentTurn } from '@/src/core/agent';
import { buildSystemPrompt, loadSkills, matchSkills } from '@/src/core/skills';
import { expandCommand, findCommand, loadCommands } from '@/src/core/commands';
import { loadHooks, runHooks } from '@/src/core/hooks';
import { prepareTurnMessages } from '@/src/core/compaction';

export default defineBackground(() => {
  // ── Side panel: open on toolbar click ──────────────────────────────────────
  chrome.sidePanel
    ?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});

  // ── Keep the agent-opened tab registry in sync ─────────────────────────────
  // If a tracked tab goes away (user closed it, navigation crash, etc.), forget
  // it so close_temp_tabs never targets a stale id or a tab the user reclaimed.
  chrome.tabs.onRemoved.addListener((tabId) => {
    void untrackTab(tabId);
  });

  // ── Primitive context shared by registry + direct runPrimitive calls ───────
  const registryCtx: PrimitiveContext = {
    getActiveTabId: async () => {
      const [t] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      if (!t?.id) throw new Error('No active tab');
      return t.id;
    },
  };

  // ── Singleton tool registry (init lazily on first use) ─────────────────────
  const registry = new ToolRegistry(registryCtx);
  let initialized = false;
  async function ensureInit(): Promise<void> {
    if (!initialized) {
      await registry.init();
      initialized = true;
    }
  }

  // ── Cross-turn / event-driven state ────────────────────────────────────────
  // The currently-connected panel port, so events that fire outside a turn
  // (navigation, keyboard commands, storage changes) can still post notices and
  // refresh UI state.
  let activePort: chrome.runtime.Port | null = null;
  // Navigation-hook injections collected since the last turn; drained into the
  // next user turn's system prompt.
  let pendingNavInjections: string[] = [];

  // ── Settings helpers ───────────────────────────────────────────────────────
  function defaultSettings(): Settings {
    const providers = {} as Settings['providers'];
    for (const p of PROVIDER_LIST) {
      providers[p.id] = {
        apiKey: '',
        baseURL:
          p.id === 'openai-compatible' ? 'https://api.openai.com/v1' : undefined,
        model: p.defaultModel,
      };
    }
    return { activeProvider: 'deepseek', providers };
  }

  async function loadSettings(): Promise<Settings> {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.settings);
    const s = stored[STORAGE_KEYS.settings] as Settings | undefined;
    const def = defaultSettings();
    if (!s) return def;
    // Merge in any providers added since the settings were saved (e.g. deepseek)
    // so a newly-registered provider always has a usable slot.
    return { ...def, ...s, providers: { ...def.providers, ...s.providers } };
  }

  async function saveSettings(s: Settings): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: s });
  }

  // Build a current snapshot of UI state and post it to a specific port. Usable
  // both from inside a port handler and from event-driven refreshes.
  async function postState(port: chrome.runtime.Port): Promise<void> {
    await ensureInit();
    port.postMessage({
      type: 'state',
      settings: await loadSettings(),
      tools: registry.summaries(),
      transcript: pathMessages(await loadSession()),
    } satisfies BgToPanel);
  }

  // ── Port handling: one panel connection ────────────────────────────────────
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;

    activePort = port;

    // Per-port abort controller for the in-flight agent turn.
    let controller = new AbortController();

    const post = (msg: BgToPanel) => port.postMessage(msg);

    port.onMessage.addListener((raw) => {
      // The panel only ever sends PanelToBg messages.
      const msg = raw as PanelToBg;
      void handle(msg);
    });

    // ── The full user turn: skills, hooks, mentions, compaction, agent loop ──
    async function runUserTurn(text: string, mentions: Mention[]): Promise<void> {
      await ensureInit();
      controller = new AbortController();

      // 1) Resolve the active tab URL (drives skill matching + site instructions).
      const [tab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      const activeUrl = tab?.url;

      // 2) Auto-activate skills whose autoUrlPattern matches the active URL.
      const skills = await loadSkills();
      for (const s of matchSkills(skills, activeUrl)) {
        registry.activateSkill(s);
      }

      // 3) Hooks: collect inject/notify on the user_message event, plus drain any
      //    navigation injections staged since the last turn.
      const settings = await loadSettings();
      const injections: string[] = [];
      if (settings.hooksEnabled !== false) {
        const r = runHooks(await loadHooks(), 'user_message', text);
        injections.push(...r.injections);
        r.notices.forEach((n) => post({ type: 'notice', text: n }));
      }
      if (pendingNavInjections.length > 0) {
        injections.push(...pendingNavInjections);
        pendingNavInjections = [];
      }

      // 4) Resolve @-mentions into a prependable context block.
      // resolveMentions passes -1 as the sentinel for "@active"; map that to no
      // tabId so runPrimitive falls back to the active tab.
      const readPage = (tabId: number) =>
        runPrimitive(
          'read_page',
          tabId >= 0 ? { tabId } : {},
          registryCtx,
        ) as Promise<{ title: string; url: string; text: string }>;
      const ctxBlock = await resolveMentions(mentions, readPage);
      const userText = ctxBlock ? ctxBlock + '\n\n' + text : text;

      // 5) Record the user turn.
      let session = appendMessage(await loadSession(), {
        role: 'user',
        content: userText,
      });
      await saveSession(session);

      // 6) Compaction: fold older history into a rolling summary near the window.
      const prep = await prepareTurnMessages(session, settings);
      if (prep.compactedCount > 0) {
        await saveSession(prep.session);
        post({
          type: 'notice',
          text: `🗜 compacted ${prep.compactedCount} earlier messages`,
        });
        session = prep.session;
      }

      // 7) Assemble the full system prompt (base + instructions + skills + hooks).
      const system = buildSystemPrompt(
        settings.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT,
        settings,
        skills,
        activeUrl,
        injections,
      );

      // 8) Run the agent loop.
      post({ type: 'assistant_start' });
      const appended = await runAgentTurn({
        settings,
        registry,
        messages: prep.messages,
        signal: controller.signal,
        system,
        cb: {
          onAssistantStart: () => {},
          onText: (t: string) => post({ type: 'assistant_delta', text: t }),
          onToolCall: (call: ToolCall) => post({ type: 'tool_call', call }),
          onToolResult: (result: ToolResult) =>
            post({ type: 'tool_result', result }),
          onError: (error: string) => post({ type: 'error', error }),
        },
      });

      // 9) Persist every message produced this turn, then fire turn_done hooks.
      for (const m of appended) {
        session = appendMessage(session, m);
      }
      await saveSession(session);

      if (settings.hooksEnabled !== false) {
        runHooks(await loadHooks(), 'turn_done', text).notices.forEach((n) =>
          post({ type: 'notice', text: n }),
        );
      }

      post({ type: 'turn_done' });
    }

    async function handle(msg: PanelToBg): Promise<void> {
      try {
        switch (msg.type) {
          case 'get_state': {
            await postState(port);
            break;
          }

          case 'set_settings': {
            await saveSettings(msg.settings);
            await postState(port);
            break;
          }

          case 'abort': {
            controller.abort();
            post({ type: 'notice', text: 'Aborted.' });
            break;
          }

          case 'user_message': {
            await runUserTurn(msg.text, msg.mentions);
            break;
          }

          case 'slash': {
            await handleSlash(msg.command, msg.args);
            break;
          }
        }
      } catch (e) {
        post({ type: 'error', error: e instanceof Error ? e.message : String(e) });
      }
    }

    // ── Slash commands ───────────────────────────────────────────────────────
    async function handleSlash(command: string, args: string): Promise<void> {
      // Custom user/agent-defined commands take precedence: expand into a prompt
      // and run a full user turn.
      const cmd = findCommand(await loadCommands(), command);
      if (cmd) {
        await runUserTurn(expandCommand(cmd, args), []);
        return;
      }

      switch (command) {
        case 'clear': {
          await resetSession();
          await postState(port);
          break;
        }

        case 'reload': {
          await registry.reload();
          post({ type: 'notice', text: 'Reloaded tools.' });
          await postState(port);
          break;
        }

        case 'tools': {
          await ensureInit();
          const list = registry
            .summaries()
            .map((t) => `• ${t.name} (${t.source}) — ${t.description}`)
            .join('\n');
          post({
            type: 'notice',
            text: list ? `Tools:\n${list}` : 'No tools.',
          });
          break;
        }

        case 'model': {
          const settings = await loadSettings();
          const arg = args.trim();
          const provider = PROVIDER_LIST.find((p) => p.id === arg);
          if (provider) {
            settings.activeProvider = provider.id;
          } else if (arg) {
            const ps = settings.providers[settings.activeProvider as ProviderId];
            if (ps) ps.model = arg;
          }
          await saveSettings(settings);
          await postState(port);
          break;
        }

        case 'keys': {
          post({
            type: 'notice',
            text: 'Open Settings to manage API keys.',
          });
          break;
        }

        case 'tree': {
          const session = await loadSession();
          const count = Object.keys(session.nodes).length;
          post({
            type: 'notice',
            text: `Session tree: ${count} node${count === 1 ? '' : 's'}.`,
          });
          break;
        }

        default: {
          post({ type: 'notice', text: `Unknown command: /${command}` });
        }
      }
    }

    port.onDisconnect.addListener(() => {
      // Stop any in-flight work when the panel closes.
      controller.abort();
      if (activePort === port) activePort = null;
    });
  });

  // ── Keyboard commands (manifest "commands") ────────────────────────────────
  chrome.commands?.onCommand.addListener((command) => {
    void (async () => {
      if (command === 'open-panel') {
        const win = await chrome.windows.getCurrent();
        chrome.sidePanel.open({ windowId: win.id! }).catch(() => {});
      } else if (command === 'new-chat') {
        await resetSession();
        if (activePort) await postState(activePort);
      }
    })();
  });

  // ── Navigation hooks: stage injections for the next turn, post notices now ──
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete' || !tab.url) return;
    const url = tab.url;
    void (async () => {
      const settings = await loadSettings();
      if (settings.hooksEnabled === false) return;
      const r = runHooks(await loadHooks(), 'navigation', url);
      if (r.injections.length > 0) pendingNavInjections.push(...r.injections);
      if (activePort) {
        const p = activePort;
        r.notices.forEach((n) => p.postMessage({ type: 'notice', text: n }));
      }
    })();
  });

  // ── Storage changes: refresh the panel when surface stores mutate ──────────
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const watched = [
      STORAGE_KEYS.skills,
      STORAGE_KEYS.commands,
      STORAGE_KEYS.hooks,
      STORAGE_KEYS.settings,
    ];
    if (!watched.some((k) => k in changes)) return;
    if (activePort) void postState(activePort);
  });
});
