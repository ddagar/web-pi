// Web-Pi — full-page manager (options page).
//
// A dark, tabbed manager over chrome.storage.local. Each tab reads/writes a
// storage key directly; the background auto-refreshes via storage.onChanged, so
// here we just persist. Vanilla TS, no frameworks — reuses el()/clear().

import './style.css';

import type {
  Command,
  CustomProvider,
  Hook,
  Keybinding,
  ProviderId,
  ProviderSettings,
  SiteInstruction,
  Settings,
  Skill,
} from '@/src/core/types';
import { STORAGE_KEYS, DEFAULT_COMPACTION } from '@/src/core/constants';
import { PROVIDER_LIST } from '@/src/core/providers';
import { MODEL_REGISTRY } from '@/src/core/providers/registry';
import { loadSkills, saveSkills } from '@/src/core/skills';
import { loadCommands, saveCommands } from '@/src/core/commands';
import { loadHooks, saveHooks } from '@/src/core/hooks';
import { defaultSettings } from '@/src/ui/settings';
import { el, clear } from '@/src/ui/dom';

// ─────────────────────────────────────────────────────────────────────────────
// In-memory state (mirrors storage; persisted per-tab on Save)
// ─────────────────────────────────────────────────────────────────────────────

interface State {
  settings: Settings;
  skills: Skill[];
  commands: Command[];
  hooks: Hook[];
}

const state: State = {
  settings: defaultSettings(),
  skills: [],
  commands: [],
  hooks: [],
};

/** Merge stored settings over a complete default so every field is present. */
async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const s = stored[STORAGE_KEYS.settings] as Settings | undefined;
  const def = defaultSettings();
  if (!s) return def;
  return { ...def, ...s, providers: { ...def.providers, ...s.providers } };
}

async function saveSettings(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: state.settings });
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

const uuid = (): string => crypto.randomUUID();

let toastTimer: number | undefined;
function toast(message: string, isError = false): void {
  let node = document.querySelector('.toast') as HTMLDivElement | null;
  if (!node) {
    node = el('div', { class: 'toast' }) as HTMLDivElement;
    document.body.append(node);
  }
  node.className = `toast${isError ? ' error' : ''}`;
  node.textContent = message;
  // Force reflow so the transition replays.
  void node.offsetWidth;
  node.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => node?.classList.remove('show'), 2200);
}

function input(opts: {
  value?: string;
  placeholder?: string;
  type?: string;
  list?: string;
}): HTMLInputElement {
  const node = el('input', {
    class: 'field',
    type: opts.type ?? 'text',
    placeholder: opts.placeholder ?? '',
    list: opts.list,
  }) as HTMLInputElement;
  node.value = opts.value ?? '';
  return node;
}

function textarea(opts: { value?: string; placeholder?: string; rows?: number }): HTMLTextAreaElement {
  const node = el('textarea', {
    class: 'field',
    rows: opts.rows ?? 4,
    placeholder: opts.placeholder ?? '',
  }) as HTMLTextAreaElement;
  node.value = opts.value ?? '';
  return node;
}

function checkbox(checked: boolean, label: string): { row: HTMLLabelElement; box: HTMLInputElement } {
  const box = el('input', { type: 'checkbox' }) as HTMLInputElement;
  box.checked = checked;
  const row = el('label', { class: 'checkbox-row' }, [box, el('span', { text: label })]) as HTMLLabelElement;
  return { row, box };
}

function select(options: { value: string; label: string }[], current: string): HTMLSelectElement {
  const node = el('select', { class: 'field' }) as HTMLSelectElement;
  for (const o of options) {
    const opt = el('option', { value: o.value, text: o.label }) as HTMLOptionElement;
    if (o.value === current) opt.selected = true;
    node.append(opt);
  }
  return node;
}

function fieldGroup(label: string, control: HTMLElement): HTMLElement {
  return el('div', { class: 'grow' }, [el('div', { class: 'lbl', text: label }), control]);
}

function modelDatalist(id: string, models: string[]): HTMLDataListElement {
  const dl = el('datalist', { id }) as HTMLDataListElement;
  for (const m of models) dl.append(el('option', { value: m }));
  return dl;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Providers & Models
// ─────────────────────────────────────────────────────────────────────────────

function renderProviders(host: HTMLElement): void {
  const s = state.settings;

  // Active provider selector (builtins + custom providers).
  const activeOpts = [
    ...PROVIDER_LIST.map((p) => ({ value: p.id as string, label: p.label })),
    ...(s.customProviders ?? []).map((c) => ({ value: `custom:${c.id}`, label: `${c.label} (custom)` })),
  ];
  const activeSel = select(activeOpts, s.activeProvider);

  const apiKeyInputs: Partial<Record<ProviderId, HTMLInputElement>> = {};
  const modelInputs: Partial<Record<ProviderId, HTMLInputElement>> = {};
  const baseURLInputs: Partial<Record<ProviderId, HTMLInputElement>> = {};

  const builtinCards: HTMLElement[] = [];
  for (const p of PROVIDER_LIST) {
    const ps: ProviderSettings = s.providers[p.id] ?? { apiKey: '', model: p.defaultModel, baseURL: '' };
    const listId = `models-${p.id}`;
    const apiKey = input({ value: ps.apiKey, placeholder: 'API key', type: 'password' });
    const model = input({ value: ps.model || '', placeholder: p.defaultModel, list: listId });
    const baseURL = input({
      value: ps.baseURL ?? '',
      placeholder: p.id === 'openai-compatible' ? 'Base URL (required)' : 'Base URL override (optional)',
    });
    apiKeyInputs[p.id] = apiKey;
    modelInputs[p.id] = model;
    baseURLInputs[p.id] = baseURL;

    builtinCards.push(
      el('div', { class: 'card' }, [
        el('div', { class: 'card-head' }, [
          el('span', { class: 'card-title', text: p.label }),
          el('span', { class: 'badge', text: p.id }),
        ]),
        fieldGroup('API key', apiKey),
        fieldGroup('Model', model),
        modelDatalist(listId, MODEL_REGISTRY[p.id] ?? []),
        fieldGroup('Base URL', baseURL),
      ]),
    );
  }

  // Custom providers — full CRUD.
  const customWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function renderCustom(): void {
    clear(customWrap);
    const list = state.settings.customProviders ?? [];
    if (list.length === 0) {
      customWrap.append(el('div', { class: 'empty', text: 'No custom providers.' }));
    }
    list.forEach((cp, i) => {
      const labelI = input({ value: cp.label, placeholder: 'Label' });
      const baseI = input({ value: cp.baseURL, placeholder: 'https://api.example.com/v1' });
      const keyI = input({ value: cp.apiKey, placeholder: 'API key', type: 'password' });
      const modelI = input({ value: cp.model, placeholder: 'model-id' });
      const sync = () => {
        cp.label = labelI.value.trim();
        cp.baseURL = baseI.value.trim();
        cp.apiKey = keyI.value.trim();
        cp.model = modelI.value.trim();
      };
      for (const inp of [labelI, baseI, keyI, modelI]) inp.addEventListener('input', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.settings.customProviders?.splice(i, 1);
        renderCustom();
      });

      customWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'card-head' }, [
            el('span', { class: 'card-title', text: cp.label || '(unnamed)' }),
            el('span', { class: 'badge', text: `custom:${cp.id}` }),
            el('span', { class: 'spacer' }),
            del,
          ]),
          fieldGroup('Label', labelI),
          fieldGroup('Base URL', baseI),
          fieldGroup('API key', keyI),
          fieldGroup('Model', modelI),
        ]),
      );
    });
  }
  renderCustom();

  const addCustom = el('button', { class: 'btn', text: '+ Add custom provider' });
  addCustom.addEventListener('click', () => {
    if (!state.settings.customProviders) state.settings.customProviders = [];
    const cp: CustomProvider = { id: uuid().slice(0, 8), label: 'New provider', baseURL: '', apiKey: '', model: '' };
    state.settings.customProviders.push(cp);
    // Refresh active selector to include the new entry.
    const opt = el('option', { value: `custom:${cp.id}`, text: `${cp.label} (custom)` });
    activeSel.append(opt);
    renderCustom();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save providers' });
  saveBtn.addEventListener('click', async () => {
    const providers = { ...state.settings.providers } as Record<ProviderId, ProviderSettings>;
    for (const p of PROVIDER_LIST) {
      const bu = baseURLInputs[p.id]?.value.trim();
      providers[p.id] = {
        apiKey: apiKeyInputs[p.id]?.value.trim() ?? '',
        model: modelInputs[p.id]?.value.trim() || p.defaultModel,
        baseURL: bu || undefined,
      };
    }
    state.settings.providers = providers;
    state.settings.activeProvider = activeSel.value;
    // Drop fully-empty custom providers, keep the rest as edited.
    state.settings.customProviders = (state.settings.customProviders ?? []).filter(
      (c) => c.label || c.baseURL || c.apiKey || c.model,
    );
    await saveSettings();
    toast('Providers saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Providers & Models' }),
    fieldGroup('Active provider', activeSel),
    el('div', { class: 'lbl', text: 'Built-in providers' }),
    ...builtinCards,
    el('div', { class: 'lbl', text: 'Custom providers (OpenAI-compatible)' }),
    customWrap,
    el('div', { class: 'row' }, [addCustom]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Skills
// ─────────────────────────────────────────────────────────────────────────────

function renderSkills(host: HTMLElement): void {
  const listWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function draw(): void {
    clear(listWrap);
    if (state.skills.length === 0) {
      listWrap.append(el('div', { class: 'empty', text: 'No skills yet. The agent can create them via create_skill.' }));
    }
    state.skills.forEach((sk, i) => {
      const nameI = input({ value: sk.name, placeholder: 'Skill name' });
      const descI = input({ value: sk.description, placeholder: 'Short description' });
      const instrI = textarea({ value: sk.instructions, placeholder: 'Full instructions injected when activated', rows: 5 });
      const urlI = input({ value: sk.autoUrlPattern ?? '', placeholder: 'auto-activate URL pattern (optional)' });
      const { row: enRow, box: enBox } = checkbox(sk.enabled, 'Enabled');
      const toolCount = sk.tools?.length ?? 0;

      const sync = () => {
        sk.name = nameI.value.trim();
        sk.description = descI.value.trim();
        sk.instructions = instrI.value;
        sk.autoUrlPattern = urlI.value.trim() || undefined;
        sk.enabled = enBox.checked;
      };
      for (const inp of [nameI, descI, instrI, urlI]) inp.addEventListener('input', sync);
      enBox.addEventListener('change', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.skills.splice(i, 1);
        draw();
      });

      listWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'card-head' }, [
            el('span', { class: 'card-title', text: sk.name || '(unnamed)' }),
            el('span', { class: 'badge', text: `${toolCount} tool${toolCount === 1 ? '' : 's'}` }),
            el('span', { class: 'spacer' }),
            del,
          ]),
          fieldGroup('Name', nameI),
          fieldGroup('Description', descI),
          fieldGroup('Instructions', instrI),
          fieldGroup('Auto URL pattern', urlI),
          enRow,
        ]),
      );
    });
  }
  draw();

  const add = el('button', { class: 'btn', text: '+ Add skill' });
  add.addEventListener('click', () => {
    state.skills.push({
      id: uuid(),
      name: 'New skill',
      description: '',
      instructions: '',
      enabled: true,
      createdAt: Date.now(),
    });
    draw();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save skills' });
  saveBtn.addEventListener('click', async () => {
    for (const sk of state.skills) {
      if (!sk.name.trim()) {
        toast('Every skill needs a name', true);
        return;
      }
    }
    await saveSkills(state.skills);
    toast('Skills saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Skills' }),
    el('div', { class: 'panel-note', text: 'Skills are progressively-loaded capability packages. Bundled tools are authored by the agent via create_skill and shown read-only here.' }),
    listWrap,
    el('div', { class: 'row' }, [add]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Commands
// ─────────────────────────────────────────────────────────────────────────────

function renderCommands(host: HTMLElement): void {
  const listWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function draw(): void {
    clear(listWrap);
    if (state.commands.length === 0) {
      listWrap.append(el('div', { class: 'empty', text: 'No commands. Invoke saved commands as /name in the panel.' }));
    }
    state.commands.forEach((cmd, i) => {
      const nameI = input({ value: cmd.name, placeholder: 'name (used as /name)' });
      const descI = input({ value: cmd.description ?? '', placeholder: 'Description (optional)' });
      const tplI = textarea({ value: cmd.template, placeholder: 'Prompt template — use $ARGS for the text after the command', rows: 4 });

      const sync = () => {
        cmd.name = nameI.value.trim().replace(/^\//, '');
        cmd.description = descI.value.trim() || undefined;
        cmd.template = tplI.value;
      };
      for (const inp of [nameI, descI, tplI]) inp.addEventListener('input', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.commands.splice(i, 1);
        draw();
      });

      listWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'card-head' }, [
            el('span', { class: 'card-title', text: cmd.name ? `/${cmd.name}` : '(unnamed)' }),
            el('span', { class: 'spacer' }),
            del,
          ]),
          fieldGroup('Name', nameI),
          fieldGroup('Description', descI),
          fieldGroup('Template ($ARGS expands to the invocation text)', tplI),
        ]),
      );
    });
  }
  draw();

  const add = el('button', { class: 'btn', text: '+ Add command' });
  add.addEventListener('click', () => {
    state.commands.push({ id: uuid(), name: 'new-command', template: '$ARGS', createdAt: Date.now() });
    draw();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save commands' });
  saveBtn.addEventListener('click', async () => {
    for (const c of state.commands) {
      if (!c.name.trim()) {
        toast('Every command needs a name', true);
        return;
      }
    }
    await saveCommands(state.commands);
    toast('Commands saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Commands' }),
    listWrap,
    el('div', { class: 'row' }, [add]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Hooks
// ─────────────────────────────────────────────────────────────────────────────

const HOOK_EVENTS: { value: Hook['event']; label: string }[] = [
  { value: 'user_message', label: 'user_message' },
  { value: 'turn_done', label: 'turn_done' },
  { value: 'navigation', label: 'navigation' },
];
const HOOK_ACTIONS: { value: Hook['action']['type']; label: string }[] = [
  { value: 'inject', label: 'inject' },
  { value: 'notify', label: 'notify' },
];

function renderHooks(host: HTMLElement): void {
  const listWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function draw(): void {
    clear(listWrap);
    if (state.hooks.length === 0) {
      listWrap.append(el('div', { class: 'empty', text: 'No hooks defined.' }));
    }
    state.hooks.forEach((h, i) => {
      const nameI = input({ value: h.name, placeholder: 'Hook name' });
      const eventSel = select(HOOK_EVENTS, h.event);
      const matchI = input({ value: h.match ?? '', placeholder: 'match (substring/regex; URL for navigation)' });
      const actionSel = select(HOOK_ACTIONS, h.action.type);
      const valueI = input({ value: h.action.value, placeholder: 'text to inject / notice to post' });
      const { row: enRow, box: enBox } = checkbox(h.enabled, 'Enabled');

      const sync = () => {
        h.name = nameI.value.trim();
        h.event = eventSel.value as Hook['event'];
        h.match = matchI.value.trim() || undefined;
        h.action = { type: actionSel.value as Hook['action']['type'], value: valueI.value };
        h.enabled = enBox.checked;
      };
      for (const inp of [nameI, matchI, valueI]) inp.addEventListener('input', sync);
      for (const sel of [eventSel, actionSel]) sel.addEventListener('change', sync);
      enBox.addEventListener('change', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.hooks.splice(i, 1);
        draw();
      });

      listWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'card-head' }, [
            el('span', { class: 'card-title', text: h.name || '(unnamed)' }),
            el('span', { class: 'badge', text: h.event }),
            el('span', { class: 'spacer' }),
            del,
          ]),
          fieldGroup('Name', nameI),
          el('div', { class: 'row wrap' }, [fieldGroup('Event', eventSel), fieldGroup('Action', actionSel)]),
          fieldGroup('Match', matchI),
          fieldGroup('Action value', valueI),
          enRow,
        ]),
      );
    });
  }
  draw();

  const add = el('button', { class: 'btn', text: '+ Add hook' });
  add.addEventListener('click', () => {
    state.hooks.push({
      id: uuid(),
      name: 'New hook',
      event: 'user_message',
      action: { type: 'inject', value: '' },
      enabled: true,
      createdAt: Date.now(),
    });
    draw();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save hooks' });
  saveBtn.addEventListener('click', async () => {
    for (const h of state.hooks) {
      if (!h.name.trim()) {
        toast('Every hook needs a name', true);
        return;
      }
    }
    await saveHooks(state.hooks);
    toast('Hooks saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Hooks' }),
    el('div', { class: 'panel-note', text: 'Hooks react to lifecycle events by injecting context or posting a notice. They never run a turn autonomously.' }),
    listWrap,
    el('div', { class: 'row' }, [add]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Instructions
// ─────────────────────────────────────────────────────────────────────────────

function renderInstructions(host: HTMLElement): void {
  const globalI = textarea({
    value: state.settings.instructions ?? '',
    placeholder: 'Global standing instructions, always appended to the system prompt (AGENTS.md analog).',
    rows: 6,
  });

  const siteWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function drawSites(): void {
    clear(siteWrap);
    const sites = state.settings.siteInstructions ?? [];
    if (sites.length === 0) {
      siteWrap.append(el('div', { class: 'empty', text: 'No per-site instructions.' }));
    }
    sites.forEach((si: SiteInstruction, i) => {
      const patI = input({ value: si.pattern, placeholder: 'URL substring or regex' });
      const insI = textarea({ value: si.instructions, placeholder: 'Instructions applied when the active URL matches', rows: 3 });
      const sync = () => {
        si.pattern = patI.value.trim();
        si.instructions = insI.value;
      };
      patI.addEventListener('input', sync);
      insI.addEventListener('input', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.settings.siteInstructions?.splice(i, 1);
        drawSites();
      });

      siteWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'card-head' }, [
            el('span', { class: 'card-title', text: si.pattern || '(any)' }),
            el('span', { class: 'spacer' }),
            del,
          ]),
          fieldGroup('URL pattern', patI),
          fieldGroup('Instructions', insI),
        ]),
      );
    });
  }
  drawSites();

  const addSite = el('button', { class: 'btn', text: '+ Add site instruction' });
  addSite.addEventListener('click', () => {
    if (!state.settings.siteInstructions) state.settings.siteInstructions = [];
    state.settings.siteInstructions.push({ pattern: '', instructions: '' });
    drawSites();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save instructions' });
  saveBtn.addEventListener('click', async () => {
    state.settings.instructions = globalI.value.trim() || undefined;
    state.settings.siteInstructions = (state.settings.siteInstructions ?? []).filter(
      (si) => si.pattern.trim() || si.instructions.trim(),
    );
    await saveSettings();
    toast('Instructions saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Instructions' }),
    fieldGroup('Global instructions', globalI),
    el('div', { class: 'lbl', text: 'Per-site instructions' }),
    siteWrap,
    el('div', { class: 'row' }, [addSite]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Keybindings
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'Escape', action: 'abort' },
  { key: 'Mod+K', action: 'clear' },
  { key: 'Mod+/', action: 'commands' },
];

function renderKeybindings(host: HTMLElement): void {
  const listWrap = el('div', { class: 'panel', style: 'padding:0;gap:10px' });

  function draw(): void {
    clear(listWrap);
    const binds = state.settings.keybindings ?? [];
    if (binds.length === 0) {
      listWrap.append(el('div', { class: 'empty', text: 'No custom keybindings — built-in defaults apply (shown as placeholders).' }));
    }
    binds.forEach((kb, i) => {
      const keyI = input({ value: kb.key, placeholder: 'Escape, Mod+K, Mod+/ …' });
      const actI = input({ value: kb.action, placeholder: 'abort | clear | commands | send | options | command:<name>' });
      const sync = () => {
        kb.key = keyI.value.trim();
        kb.action = actI.value.trim();
      };
      keyI.addEventListener('input', sync);
      actI.addEventListener('input', sync);

      const del = el('button', { class: 'btn danger small', text: 'Delete' });
      del.addEventListener('click', () => {
        state.settings.keybindings?.splice(i, 1);
        draw();
      });

      listWrap.append(
        el('div', { class: 'card' }, [
          el('div', { class: 'row wrap' }, [fieldGroup('Key', keyI), fieldGroup('Action', actI), del]),
        ]),
      );
    });
  }
  draw();

  const add = el('button', { class: 'btn', text: '+ Add keybinding' });
  add.addEventListener('click', () => {
    if (!state.settings.keybindings) state.settings.keybindings = [];
    state.settings.keybindings.push({ key: '', action: '' });
    draw();
  });

  const resetDefaults = el('button', { class: 'btn ghost', text: 'Load defaults' });
  resetDefaults.addEventListener('click', () => {
    state.settings.keybindings = DEFAULT_KEYBINDINGS.map((k) => ({ ...k }));
    draw();
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save keybindings' });
  saveBtn.addEventListener('click', async () => {
    state.settings.keybindings = (state.settings.keybindings ?? []).filter((k) => k.key.trim() && k.action.trim());
    await saveSettings();
    toast('Keybindings saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Keybindings' }),
    el('div', { class: 'panel-note', text: 'Defaults: Escape = abort, Mod+K = clear, Mod+/ = commands. Mod = Cmd on macOS, Ctrl elsewhere.' }),
    listWrap,
    el('div', { class: 'row' }, [add, resetDefaults]),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab: Compaction
// ─────────────────────────────────────────────────────────────────────────────

function renderCompaction(host: HTMLElement): void {
  const c = state.settings.compaction;
  const { row: enRow, box: enBox } = checkbox(c?.enabled ?? DEFAULT_COMPACTION.enabled, 'Enable auto-compaction');

  const ctxI = input({
    value: c?.contextTokens !== undefined ? String(c.contextTokens) : '',
    placeholder: String(DEFAULT_COMPACTION.contextTokens),
    type: 'number',
  });
  const keepI = input({
    value: c?.keepRecent !== undefined ? String(c.keepRecent) : '',
    placeholder: String(DEFAULT_COMPACTION.keepRecent),
    type: 'number',
  });

  const saveBtn = el('button', { class: 'btn primary', text: 'Save compaction' });
  saveBtn.addEventListener('click', async () => {
    const ctx = Number(ctxI.value.trim());
    const keep = Number(keepI.value.trim());
    state.settings.compaction = {
      enabled: enBox.checked,
      contextTokens: ctxI.value.trim() && Number.isFinite(ctx) && ctx > 0 ? ctx : DEFAULT_COMPACTION.contextTokens,
      keepRecent: keepI.value.trim() && Number.isFinite(keep) && keep >= 0 ? keep : DEFAULT_COMPACTION.keepRecent,
    };
    await saveSettings();
    toast('Compaction saved');
  });

  host.append(
    el('h2', { class: 'panel-title', text: 'Compaction' }),
    el('div', { class: 'panel-note', text: 'When the transcript nears the context window, older turns are summarized automatically. Placeholders show the built-in defaults.' }),
    enRow,
    fieldGroup('Context window (tokens)', ctxI),
    fieldGroup('Keep most-recent messages', keepI),
    el('div', { class: 'row' }, [el('span', { class: 'spacer' }), saveBtn]),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Shell: tabs + routing
// ─────────────────────────────────────────────────────────────────────────────

const TABS: { id: string; label: string; render: (host: HTMLElement) => void }[] = [
  { id: 'providers', label: 'Providers', render: renderProviders },
  { id: 'skills', label: 'Skills', render: renderSkills },
  { id: 'commands', label: 'Commands', render: renderCommands },
  { id: 'hooks', label: 'Hooks', render: renderHooks },
  { id: 'instructions', label: 'Instructions', render: renderInstructions },
  { id: 'keybindings', label: 'Keybindings', render: renderKeybindings },
  { id: 'compaction', label: 'Compaction', render: renderCompaction },
];

let activeTab = TABS[0]!.id;

function mount(): void {
  const app = document.getElementById('app');
  if (!app) return;
  clear(app);

  const header = el('div', { class: 'page-header' }, [
    el('span', { class: 'brand', text: 'Web-Pi' }),
    el('span', { class: 'sub', text: 'manager' }),
  ]);

  const tabBar = el('div', { class: 'tabs' });
  const content = el('div', { class: 'panel' });

  const draw = () => {
    // Tab buttons.
    clear(tabBar);
    for (const t of TABS) {
      const btn = el('button', { class: `tab${t.id === activeTab ? ' active' : ''}`, text: t.label });
      btn.addEventListener('click', () => {
        activeTab = t.id;
        draw();
      });
      tabBar.append(btn);
    }
    // Active panel.
    clear(content);
    const tab = TABS.find((t) => t.id === activeTab) ?? TABS[0]!;
    tab.render(content);
  };

  draw();
  app.append(header, tabBar, content);
}

async function init(): Promise<void> {
  const [settings, skills, commands, hooks] = await Promise.all([
    loadSettings(),
    loadSkills(),
    loadCommands(),
    loadHooks(),
  ]);
  state.settings = settings;
  state.skills = skills;
  state.commands = commands;
  state.hooks = hooks;
  mount();
}

void init();
