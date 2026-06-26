// Web-Pi side panel — vanilla TS, no framework.
//
// Connects to the background service worker over the PORT_NAME runtime port,
// renders the transcript + live agent stream, and provides the input surface
// (textarea, @-mention autocomplete, slash commands), a settings modal and a
// tool inspector. All shared types/protocol live in src/core.

import './style.css';

import { PORT_NAME, STORAGE_KEYS } from '@/src/core/constants';
import { PROVIDER_LIST } from '@/src/core/providers';
import { modelsFor } from '@/src/core/providers/registry';
import { parseMentions } from '@/src/core/mentions';
import type {
  BgToPanel,
  ChatMessage,
  Command,
  CustomProvider,
  Keybinding,
  PanelToBg,
  ProviderId,
  Settings,
  ToolSummary,
} from '@/src/core/types';

import { clear, el, truncate } from '@/src/ui/dom';
import { MessagesView } from '@/src/ui/messages';
import { Popup } from '@/src/ui/popup';
import { defaultSettings, openSettings } from '@/src/ui/settings';

// ─────────────────────────────────────────────────────────────────────────────
// Slash command catalogue (for the hint menu).
// ─────────────────────────────────────────────────────────────────────────────

const SLASH_COMMANDS: { cmd: string; hint: string }[] = [
  { cmd: 'model', hint: 'set the active model' },
  { cmd: 'reload', hint: 'reload generated tools' },
  { cmd: 'tree', hint: 'show the session tree' },
  { cmd: 'tools', hint: 'list available tools' },
  { cmd: 'clear', hint: 'clear the conversation' },
  { cmd: 'keys', hint: 'edit provider API keys' },
];

// ─────────────────────────────────────────────────────────────────────────────
// App state
// ─────────────────────────────────────────────────────────────────────────────

let settings: Settings = defaultSettings();
let tools: ToolSummary[] = [];
let running = false;
let port: chrome.runtime.Port | null = null;
/** Latest transcript from the background, kept so we can re-render on toggles. */
let currentTranscript: ChatMessage[] = [];
/** User-defined slash commands, refreshed from storage on each state message. */
let customCommands: Command[] = [];

// ─────────────────────────────────────────────────────────────────────────────
// Layout
// ─────────────────────────────────────────────────────────────────────────────

const app = document.getElementById('app')!;
clear(app);

// Provider <select> is (re)populated in syncHeader from PROVIDER_LIST plus any
// user-defined custom providers, so it reflects live settings as state arrives.
const providerSelect = el('select', { class: 'provider-select', title: 'Provider' }) as HTMLSelectElement;

const modelList = el('datalist', { id: 'model-options' }) as HTMLDataListElement;
const modelInput = el('input', {
  class: 'model-input',
  type: 'text',
  title: 'Model',
  placeholder: 'model',
  spellcheck: false,
  list: 'model-options',
}) as HTMLInputElement;

const toolsBtn = el('button', { class: 'icon-btn', title: 'Tool inspector', text: '⚒' }) as HTMLButtonElement;
const manageBtn = el('button', { class: 'icon-btn', title: 'Manage', text: '⊞' }) as HTMLButtonElement;
const gearBtn = el('button', { class: 'icon-btn', title: 'Settings', text: '⚙' }) as HTMLButtonElement;

const header = el('header', { class: 'header' }, [
  el('div', { class: 'brand', text: 'web-pi' }),
  providerSelect,
  modelInput,
  modelList,
  el('div', { class: 'spacer' }),
  toolsBtn,
  manageBtn,
  gearBtn,
]);

// Tool inspector panel (collapsible, hidden by default).
const toolList = el('div', { class: 'tool-list' });
const toolPanel = el('section', { class: 'tool-panel hidden' }, [
  el('div', { class: 'tool-panel-title', text: 'Tools' }),
  toolList,
]);

// Messages.
const messagesEl = el('main', { class: 'messages' });
const messages = new MessagesView(messagesEl);

// Input area.
const textarea = el('textarea', {
  class: 'input',
  rows: 1,
  placeholder: 'Message Web-Pi…  (@ to reference a tab, / for commands)',
}) as HTMLTextAreaElement;

const sendBtn = el('button', { class: 'btn primary send-btn', text: 'Send' }) as HTMLButtonElement;
const stopBtn = el('button', { class: 'btn danger send-btn hidden', text: 'Stop' }) as HTMLButtonElement;

const inputWrap = el('div', { class: 'input-wrap' }, [textarea, sendBtn, stopBtn]);
const footer = el('footer', { class: 'footer' }, [inputWrap]);

// Autocomplete popup (anchored over the footer).
const popup = new Popup(footer);

app.append(header, toolPanel, messagesEl, footer);

// ─────────────────────────────────────────────────────────────────────────────
// Background port
// ─────────────────────────────────────────────────────────────────────────────

function post(msg: PanelToBg): void {
  try {
    port?.postMessage(msg);
  } catch {
    // Port may have died (worker asleep); reconnect and retry once.
    connect();
    try {
      port?.postMessage(msg);
    } catch {
      /* give up silently */
    }
  }
}

function connect(): void {
  port = chrome.runtime.connect({ name: PORT_NAME });
  port.onMessage.addListener((m) => onBgMessage(m as BgToPanel));
  port.onDisconnect.addListener(() => {
    port = null;
    // Reconnect shortly; the worker likely went idle.
    setTimeout(connect, 400);
  });
  port.postMessage({ type: 'get_state' } satisfies PanelToBg);
}

function onBgMessage(msg: BgToPanel): void {
  switch (msg.type) {
    case 'state':
      settings = msg.settings;
      tools = msg.tools;
      syncHeader();
      renderTools();
      void refreshCommands();
      currentTranscript = msg.transcript;
      messages.setHideLogs(settings.hideLogs ?? false);
      messages.renderTranscript(msg.transcript);
      break;
    case 'assistant_start':
      messages.assistantStart();
      break;
    case 'assistant_delta':
      messages.delta(msg.text);
      break;
    case 'tool_call':
      messages.toolCall(msg.call);
      break;
    case 'tool_result':
      messages.toolResult(msg.result);
      break;
    case 'turn_done':
      setRunning(false);
      post({ type: 'get_state' });
      break;
    case 'notice':
      messages.system(msg.text, 'notice');
      break;
    case 'error':
      messages.system(msg.error, 'error');
      setRunning(false);
      break;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Header sync + provider/model editing
// ─────────────────────────────────────────────────────────────────────────────

const CUSTOM_PREFIX = 'custom:';

/** The CustomProvider backing the active provider, if it is a `custom:<id>` key. */
function activeCustomProvider(): CustomProvider | undefined {
  const key = settings.activeProvider;
  if (!key.startsWith(CUSTOM_PREFIX)) return undefined;
  const id = key.slice(CUSTOM_PREFIX.length);
  return settings.customProviders?.find((p) => p.id === id);
}

/** Current model id for the active provider (custom or builtin). */
function activeModel(): string {
  const custom = activeCustomProvider();
  if (custom) return custom.model ?? '';
  return settings.providers[settings.activeProvider as ProviderId]?.model ?? '';
}

/** Repopulate the provider <select> from builtins + custom providers. */
function rebuildProviderOptions(): void {
  clear(providerSelect);
  for (const p of PROVIDER_LIST) {
    providerSelect.append(el('option', { value: p.id, text: p.label }));
  }
  for (const cp of settings.customProviders ?? []) {
    providerSelect.append(el('option', { value: `${CUSTOM_PREFIX}${cp.id}`, text: cp.label }));
  }
}

/** Repopulate the model <datalist> with the known models for the active provider. */
function rebuildModelList(): void {
  clear(modelList);
  for (const m of modelsFor(settings.activeProvider, settings)) {
    modelList.append(el('option', { value: m }));
  }
}

function syncHeader(): void {
  rebuildProviderOptions();
  providerSelect.value = settings.activeProvider;
  modelInput.value = activeModel();
  rebuildModelList();
}

providerSelect.addEventListener('change', () => {
  settings = { ...settings, activeProvider: providerSelect.value };
  syncHeader();
  post({ type: 'set_settings', settings });
});

modelInput.addEventListener('change', () => {
  const value = modelInput.value.trim();
  const custom = activeCustomProvider();
  if (custom) {
    const list = (settings.customProviders ?? []).map((p) =>
      p.id === custom.id ? { ...p, model: value } : p,
    );
    settings = { ...settings, customProviders: list };
  } else {
    const id = settings.activeProvider as ProviderId;
    const next = { ...settings.providers[id], model: value };
    settings = { ...settings, providers: { ...settings.providers, [id]: next } };
  }
  rebuildModelList();
  post({ type: 'set_settings', settings });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tool inspector
// ─────────────────────────────────────────────────────────────────────────────

function renderTools(): void {
  clear(toolList);
  if (tools.length === 0) {
    toolList.append(el('div', { class: 'tool-empty', text: 'No tools loaded.' }));
    return;
  }
  for (const t of tools) {
    toolList.append(
      el('div', { class: 'tool-row' }, [
        el('div', { class: 'tool-row-head' }, [
          el('span', { class: 'tool-name', text: t.name }),
          el('span', { class: `tool-badge ${t.source}`, text: t.source }),
        ]),
        el('div', { class: 'tool-desc', text: truncate(t.description, 160) }),
      ]),
    );
  }
}

toolsBtn.addEventListener('click', () => {
  toolPanel.classList.toggle('hidden');
  toolsBtn.classList.toggle('active', !toolPanel.classList.contains('hidden'));
});

// Open the full manager (skills/commands/hooks/providers) in a tab. The options
// page declares open_in_tab:false, so we open it explicitly rather than via
// chrome.runtime.openOptionsPage (which would target the panel context).
function openManager(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
}

manageBtn.addEventListener('click', openManager);

gearBtn.addEventListener('click', () => {
  openSettings(settings, (next) => {
    settings = next;
    syncHeader();
    // Apply the log visibility immediately for snappy feedback (the background
    // state round-trip will reaffirm it).
    messages.setHideLogs(settings.hideLogs ?? false);
    messages.renderTranscript(currentTranscript);
    post({ type: 'set_settings', settings });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Running state
// ─────────────────────────────────────────────────────────────────────────────

function setRunning(value: boolean): void {
  running = value;
  sendBtn.classList.toggle('hidden', value);
  stopBtn.classList.toggle('hidden', !value);
  textarea.disabled = value;
  if (!value) textarea.focus();
}

// ─────────────────────────────────────────────────────────────────────────────
// Send
// ─────────────────────────────────────────────────────────────────────────────

function send(): void {
  if (running) return;
  const text = textarea.value.trim();
  if (!text) return;

  if (text.startsWith('/')) {
    const body = text.slice(1);
    const sp = body.search(/\s/);
    const command = sp < 0 ? body : body.slice(0, sp);
    const args = sp < 0 ? '' : body.slice(sp + 1).trim();
    // Convenience: /keys opens the settings modal in addition to notifying bg.
    if (command === 'keys') {
      openSettings(settings, (next) => {
        settings = next;
        syncHeader();
        post({ type: 'set_settings', settings });
      });
    }
    messages.system(`\`/${command}${args ? ' ' + args : ''}\``, 'system');
    post({ type: 'slash', command, args });
    resetInput();
    return;
  }

  const mentions = parseMentions(text);
  messages.appendUser(text);
  post({ type: 'user_message', text, mentions });
  setRunning(true);
  resetInput();
}

function resetInput(): void {
  textarea.value = '';
  autoGrow();
  popup.hide();
}

sendBtn.addEventListener('click', send);
stopBtn.addEventListener('click', () => post({ type: 'abort' }));

// ─────────────────────────────────────────────────────────────────────────────
// Textarea: auto-grow, keyboard, autocomplete
// ─────────────────────────────────────────────────────────────────────────────

function autoGrow(): void {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
}

textarea.addEventListener('input', () => {
  autoGrow();
  void updateAutocomplete();
});

textarea.addEventListener('keydown', (e) => {
  if (popup.visible) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      popup.move(1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      popup.move(-1);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      popup.pickSelected();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      popup.hide();
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    send();
  }
});

textarea.addEventListener('blur', () => {
  // Delay so a popup mousedown-pick can run first.
  setTimeout(() => popup.hide(), 120);
});

// ── autocomplete dispatch ────────────────────────────────────────────────────

async function updateAutocomplete(): Promise<void> {
  const value = textarea.value;
  const cursor = textarea.selectionStart ?? value.length;

  // Slash hint menu: only while typing the command word (before any space).
  if (value.startsWith('/') && value.indexOf(' ') < 0) {
    showSlashHints(value.slice(1).toLowerCase());
    return;
  }

  // @-mention autocomplete.
  const token = detectMentionToken(value, cursor);
  if (token) {
    await showMentionMenu(token.start, cursor, token.query.toLowerCase());
    return;
  }

  popup.hide();
}

/** Refresh the user-defined slash commands from storage (fire-and-forget). */
async function refreshCommands(): Promise<void> {
  try {
    const got = await chrome.storage.local.get(STORAGE_KEYS.commands);
    const list = got[STORAGE_KEYS.commands];
    customCommands = Array.isArray(list) ? (list as Command[]) : [];
  } catch {
    customCommands = [];
  }
}

function showSlashHints(prefix: string): void {
  const builtin = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(prefix)).map((c) => ({
    cmd: c.cmd,
    hint: c.hint,
  }));
  const custom = customCommands
    .filter((c) => c.name.toLowerCase().startsWith(prefix))
    .map((c) => ({ cmd: c.name, hint: c.description ?? 'custom command' }));

  popup.show(
    [...builtin, ...custom].map((c) => ({
      label: `/${c.cmd}`,
      hint: c.hint,
      onPick: () => {
        textarea.value = `/${c.cmd} `;
        textarea.focus();
        autoGrow();
        popup.hide();
      },
    })),
  );
}

/** Locate the @-token immediately preceding the cursor, if any. */
function detectMentionToken(value: string, cursor: number): { start: number; query: string } | null {
  let i = cursor - 1;
  while (i >= 0) {
    const ch = value[i];
    if (ch === '@') break;
    if (ch === undefined || /\s/.test(ch)) return null;
    i--;
  }
  if (i < 0 || value[i] !== '@') return null;
  // The '@' must sit at a word boundary (start or after whitespace).
  const prev = i > 0 ? value[i - 1] : undefined;
  if (prev !== undefined && !/\s/.test(prev)) return null;
  return { start: i, query: value.slice(i + 1, cursor) };
}

async function showMentionMenu(start: number, cursor: number, query: string): Promise<void> {
  const items: { label: string; hint?: string; onPick: () => void }[] = [];

  // "active tab" option is always offered (matches empty query or "act…").
  if (!query || 'active'.startsWith(query)) {
    items.push({ label: '@active', hint: 'current tab', onPick: () => insertMention(start, cursor, '@active') });
  }

  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    /* tabs permission/edge cases — fall back to active only */
  }

  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const title = tab.title ?? '(untitled)';
    const url = tab.url ?? '';
    const hay = `${title} ${url}`.toLowerCase();
    if (query && !hay.includes(query) && !String(tab.id).startsWith(query)) continue;
    items.push({
      label: `@tab:${tab.id}`,
      hint: truncate(title, 40),
      onPick: () => insertMention(start, cursor, `@tab:${tab.id}`),
    });
    if (items.length >= 12) break;
  }

  popup.show(items);
}

function insertMention(start: number, end: number, insert: string): void {
  const value = textarea.value;
  const next = `${value.slice(0, start)}${insert} ${value.slice(end)}`;
  textarea.value = next;
  const caret = start + insert.length + 1;
  textarea.focus();
  textarea.setSelectionRange(caret, caret);
  autoGrow();
  popup.hide();
}

// ─────────────────────────────────────────────────────────────────────────────
// Panel keyboard shortcuts
// ─────────────────────────────────────────────────────────────────────────────

/** Defaults, used when settings.keybindings is empty/unset. Mod = Cmd/Ctrl. */
const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'Escape', action: 'abort' },
  { key: 'Mod+K', action: 'clear' },
  { key: 'Mod+/', action: 'commands' },
];

/** Defaults overlaid with any user overrides (matched by key, case-insensitive). */
function effectiveKeybindings(): Keybinding[] {
  const overrides = settings.keybindings ?? [];
  if (overrides.length === 0) return DEFAULT_KEYBINDINGS;
  const byKey = new Map<string, Keybinding>();
  for (const b of DEFAULT_KEYBINDINGS) byKey.set(b.key.toLowerCase(), b);
  for (const b of overrides) byKey.set(b.key.toLowerCase(), b);
  return [...byKey.values()];
}

/** Does a KeyboardEvent satisfy a binding spec like "Escape", "Mod+K", "Mod+/"? */
function matchKey(e: KeyboardEvent, spec: string): boolean {
  const parts = spec.split('+').map((p) => p.trim()).filter(Boolean);
  const main = parts[parts.length - 1] ?? '';
  const needMod = parts.slice(0, -1).some((p) => /^(mod|cmd|ctrl|control|meta)$/i.test(p));
  const needShift = parts.some((p) => /^shift$/i.test(p));
  const needAlt = parts.some((p) => /^(alt|option)$/i.test(p));
  const hasMod = e.metaKey || e.ctrlKey;
  if (needMod !== hasMod) return false;
  if (needShift !== e.shiftKey) return false;
  if (needAlt !== e.altKey) return false;
  return e.key.toLowerCase() === main.toLowerCase();
}

/** Focus the textarea and insert "/" at the caret to open the command menu. */
function openCommandMenu(): void {
  textarea.focus();
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const v = textarea.value;
  textarea.value = `${v.slice(0, start)}/${v.slice(end)}`;
  const caret = start + 1;
  textarea.setSelectionRange(caret, caret);
  autoGrow();
  void updateAutocomplete();
}

function runKeyAction(action: string): void {
  if (action === 'send') {
    send();
    return;
  }
  if (action === 'abort') {
    if (running) post({ type: 'abort' });
    return;
  }
  if (action === 'clear') {
    post({ type: 'slash', command: 'clear', args: '' });
    return;
  }
  if (action === 'commands') {
    openCommandMenu();
    return;
  }
  if (action === 'options') {
    openManager();
    return;
  }
  if (action.startsWith('command:')) {
    post({ type: 'slash', command: action.slice('command:'.length), args: '' });
    return;
  }
}

document.addEventListener('keydown', (e) => {
  for (const b of effectiveKeybindings()) {
    if (!matchKey(e, b.key)) continue;
    e.preventDefault();
    runKeyAction(b.action);
    return;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Boot
// ─────────────────────────────────────────────────────────────────────────────

syncHeader();
renderTools();
void refreshCommands();
messages.renderTranscript([]);
connect();
textarea.focus();
