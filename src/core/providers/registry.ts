// Known model ids per builtin provider, plus a resolver that also handles
// user-defined `custom:<id>` providers. Kept adapter-free to avoid import cycles.

import type { ProviderId, Settings } from '@/src/core/types';

/** Curated, current model ids for each builtin provider. */
export const MODEL_REGISTRY: Record<string, string[]> = {
  anthropic: ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
  openai: ['gpt-4o', 'gpt-4o-mini', 'o3', 'o4-mini'],
  gemini: ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-1.5-flash'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  'openai-compatible': [],
} satisfies Record<ProviderId, string[]>;

/**
 * Models available for a given provider key.
 * - `custom:<id>` → the single configured model of that CustomProvider (or []).
 * - builtin ProviderId → its registry list.
 */
export function modelsFor(providerKey: string, settings: Settings): string[] {
  if (providerKey.startsWith('custom:')) {
    const id = providerKey.slice('custom:'.length);
    const custom = settings.customProviders?.find((p) => p.id === id);
    return custom && custom.model ? [custom.model] : [];
  }
  return MODEL_REGISTRY[providerKey] ?? [];
}
