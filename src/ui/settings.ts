// Settings: a default factory + the settings modal.

import type { ProviderId, ProviderSettings, Settings } from '@/src/core/types';
import { PROVIDER_LIST } from '@/src/core/providers';
import { el } from './dom';

/** Build a complete default Settings object from the provider registry. */
export function defaultSettings(): Settings {
  const providers = {} as Record<ProviderId, ProviderSettings>;
  for (const p of PROVIDER_LIST) {
    providers[p.id] = { apiKey: '', model: p.defaultModel, baseURL: '' };
  }
  return {
    activeProvider: 'deepseek',
    providers,
    systemPrompt: '',
    temperature: undefined,
  };
}

/**
 * Open the settings modal pre-filled from `current`. Calls `onSave` with the
 * edited Settings (and closes) when the user saves; just closes on cancel.
 */
export function openSettings(current: Settings, onSave: (s: Settings) => void): void {
  // Field references, keyed by provider, so we can read them back on save.
  const apiKeyInputs = {} as Record<ProviderId, HTMLInputElement>;
  const modelInputs = {} as Record<ProviderId, HTMLInputElement>;
  const baseURLInputs = {} as Record<ProviderId, HTMLInputElement>;

  const activeSelect = el('select', { class: 'field' }) as HTMLSelectElement;

  const providerBlocks: HTMLElement[] = [];
  for (const p of PROVIDER_LIST) {
    const ps = current.providers[p.id];

    const opt = el('option', { value: p.id, text: p.label }) as HTMLOptionElement;
    if (current.activeProvider === p.id) opt.selected = true;
    activeSelect.append(opt);

    const apiKey = el('input', {
      class: 'field',
      type: 'password',
      placeholder: 'API key',
      value: ps.apiKey,
    }) as HTMLInputElement;
    const model = el('input', {
      class: 'field',
      type: 'text',
      placeholder: p.defaultModel,
      value: ps.model || p.defaultModel,
    }) as HTMLInputElement;
    const baseURL = el('input', {
      class: 'field',
      type: 'text',
      placeholder:
        p.id === 'openai-compatible' ? 'Base URL (required)' : 'Base URL override (optional)',
      value: ps.baseURL ?? '',
    }) as HTMLInputElement;

    apiKeyInputs[p.id] = apiKey;
    modelInputs[p.id] = model;
    baseURLInputs[p.id] = baseURL;

    providerBlocks.push(
      el('fieldset', { class: 'provider-block' }, [
        el('legend', { text: p.label }),
        el('label', { class: 'lbl', text: 'API key' }),
        apiKey,
        el('label', { class: 'lbl', text: 'Model' }),
        model,
        el('label', { class: 'lbl', text: 'Base URL' }),
        baseURL,
      ]),
    );
  }

  const systemPrompt = el('textarea', {
    class: 'field',
    rows: 4,
    placeholder: 'System prompt override (blank = built-in default)',
  }) as HTMLTextAreaElement;
  systemPrompt.value = current.systemPrompt ?? '';

  const temperature = el('input', {
    class: 'field',
    type: 'number',
    step: '0.1',
    min: '0',
    max: '2',
    placeholder: 'default',
  }) as HTMLInputElement;
  temperature.value = current.temperature === undefined ? '' : String(current.temperature);

  const hideLogs = el('input', { type: 'checkbox' }) as HTMLInputElement;
  hideLogs.checked = current.hideLogs === true;

  const close = () => overlay.remove();

  const save = () => {
    const providers = {} as Record<ProviderId, ProviderSettings>;
    for (const p of PROVIDER_LIST) {
      const bu = baseURLInputs[p.id].value.trim();
      providers[p.id] = {
        apiKey: apiKeyInputs[p.id].value.trim(),
        model: modelInputs[p.id].value.trim() || p.defaultModel,
        baseURL: bu || undefined,
      };
    }
    const tempRaw = temperature.value.trim();
    const tempNum = tempRaw === '' ? undefined : Number(tempRaw);
    const next: Settings = {
      activeProvider: activeSelect.value as ProviderId,
      providers,
      systemPrompt: systemPrompt.value.trim() || undefined,
      temperature: tempNum !== undefined && Number.isFinite(tempNum) ? tempNum : undefined,
      hideLogs: hideLogs.checked,
    };
    onSave(next);
    close();
  };

  const overlay = el('div', { class: 'modal-overlay' }, [
    el('div', { class: 'modal' }, [
      el('div', { class: 'modal-header' }, [
        el('span', { text: 'Settings' }),
        el('button', { class: 'icon-btn', title: 'Close', text: '✕' }),
      ]),
      el('div', { class: 'modal-body' }, [
        el('label', { class: 'lbl', text: 'Active provider' }),
        activeSelect,
        ...providerBlocks,
        el('label', { class: 'lbl', text: 'System prompt' }),
        systemPrompt,
        el('label', { class: 'lbl', text: 'Temperature' }),
        temperature,
        el('label', { class: 'lbl checkbox-row' }, [hideLogs, el('span', { text: 'Hide tool activity log' })]),
      ]),
      el('div', { class: 'modal-footer' }, [
        el('button', { class: 'btn ghost', text: 'Cancel' }),
        el('button', { class: 'btn primary', text: 'Save' }),
      ]),
    ]),
  ]);

  // Wire buttons.
  const closeBtn = overlay.querySelector('.modal-header .icon-btn') as HTMLButtonElement;
  const cancelBtn = overlay.querySelector('.modal-footer .ghost') as HTMLButtonElement;
  const saveBtn = overlay.querySelector('.modal-footer .primary') as HTMLButtonElement;
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  saveBtn.addEventListener('click', save);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  document.body.append(overlay);
  apiKeyInputs[current.activeProvider as ProviderId]?.focus();
}
