// Provider registry + shared streaming helpers.
//
// Each provider lives in its own file and exports a ProviderAdapter. This
// module wires them into the lookup structures the rest of the app uses, and
// hosts the small SSE utilities the adapters share. The helpers are declared
// as hoisted `function` declarations so they remain safe to import from the
// adapter modules despite the (harmless) circular import they create.

import type { ProviderAdapter, ProviderId, Settings, StreamDelta } from '@/src/core/types';
import { anthropicAdapter } from './anthropic';
import { openaiAdapter } from './openai';
import { geminiAdapter } from './gemini';
import { deepseekAdapter } from './deepseek';
import { openaiCompatibleAdapter } from './openai-compatible';

// ─────────────────────────────────────────────────────────────────────────────
// Registry
// ─────────────────────────────────────────────────────────────────────────────

export const PROVIDERS: Record<ProviderId, ProviderAdapter> = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter,
  deepseek: deepseekAdapter,
  'openai-compatible': openaiCompatibleAdapter,
};

export function getAdapter(id: ProviderId): ProviderAdapter {
  const adapter = PROVIDERS[id];
  if (!adapter) throw new Error(`Unknown provider: ${id}`);
  return adapter;
}

/** A fully resolved provider ready to issue a ChatRequest. */
export interface ResolvedProvider {
  adapter: ProviderAdapter;
  model: string;
  apiKey: string;
  baseURL?: string;
}

const CUSTOM_PREFIX = 'custom:';

/**
 * Resolve Settings.activeProvider (a builtin ProviderId or `custom:<id>`) into a
 * concrete adapter + credentials. Custom providers reuse the OpenAI-compatible
 * adapter with their own base URL.
 */
export function resolveProvider(settings: Settings): ResolvedProvider {
  const active = settings.activeProvider;

  if (active.startsWith(CUSTOM_PREFIX)) {
    const id = active.slice(CUSTOM_PREFIX.length);
    const cp = (settings.customProviders ?? []).find((c) => c.id === id);
    if (!cp) throw new Error(`Unknown custom provider: ${id}`);
    return {
      adapter: openaiCompatibleAdapter,
      model: cp.model,
      apiKey: cp.apiKey,
      baseURL: cp.baseURL,
    };
  }

  const adapter = PROVIDERS[active as ProviderId];
  if (!adapter) throw new Error(`Unknown provider: ${active}`);
  const ps = settings.providers[active as ProviderId];
  return {
    adapter,
    model: ps?.model || adapter.defaultModel,
    apiKey: ps?.apiKey ?? '',
    baseURL: ps?.baseURL,
  };
}

export const PROVIDER_LIST: { id: ProviderId; label: string; defaultModel: string }[] = (
  Object.keys(PROVIDERS) as ProviderId[]
).map((id) => {
  const a = PROVIDERS[id];
  return { id: a.id, label: a.label, defaultModel: a.defaultModel };
});

// ─────────────────────────────────────────────────────────────────────────────
// Shared SSE helpers (used by every adapter)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reads a streaming Response body and yields the payload of each `data:` SSE
 * line (with the `data:` prefix stripped). Works for OpenAI, Gemini (alt=sse)
 * and Anthropic, whose event type is carried inside the JSON payload itself.
 */
export async function* sseData(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('data:')) yield line.slice(5).replace(/^ /, '');
      }
    }
    buffer += decoder.decode();
    const last = buffer.replace(/\r$/, '');
    if (last.startsWith('data:')) yield last.slice(5).replace(/^ /, '');
  } finally {
    reader.releaseLock();
  }
}

/** Builds an error StreamDelta from a non-OK HTTP response (status + body). */
export async function errorDelta(res: Response): Promise<StreamDelta> {
  let body = '';
  try {
    body = await res.text();
  } catch {
    /* ignore */
  }
  const suffix = body ? `: ${body}` : '';
  return { type: 'error', error: `HTTP ${res.status} ${res.statusText}${suffix}` };
}

/** Wraps a thrown fetch/parse error as an error StreamDelta (aborts excluded). */
export function exceptionDelta(err: unknown): StreamDelta {
  const message = err instanceof Error ? err.message : String(err);
  return { type: 'error', error: message };
}
