// Lifecycle hooks: inject context or post notices on agent events.
// Hooks NEVER run a turn autonomously — they only collect injections/notices.

import { Hook } from '@/src/core/types';
import { STORAGE_KEYS } from '@/src/core/constants';

/** Load persisted hooks (defaults to []). */
export async function loadHooks(): Promise<Hook[]> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.hooks);
  const value = raw[STORAGE_KEYS.hooks];
  return Array.isArray(value) ? (value as Hook[]) : [];
}

/** Persist the full set of hooks. */
export async function saveHooks(hooks: Hook[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.hooks]: hooks });
}

/**
 * Test a hook's `match` against text. Empty/whitespace pattern always matches.
 * Tries a case-insensitive RegExp first; on invalid pattern falls back to a
 * case-insensitive substring test. Never throws.
 */
export function isMatch(pattern: string | undefined, text: string): boolean {
  if (pattern === undefined) return true;
  const trimmed = pattern.trim();
  if (trimmed === '') return true;
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

/**
 * Run all enabled hooks registered for `event` whose match passes against
 * `text`. Collects 'inject' actions into injections and 'notify' actions into
 * notices. Pure and synchronous; never throws.
 */
export function runHooks(
  hooks: Hook[],
  event: Hook['event'],
  text: string,
): { injections: string[]; notices: string[] } {
  const injections: string[] = [];
  const notices: string[] = [];

  for (const hook of hooks) {
    if (!hook.enabled) continue;
    if (hook.event !== event) continue;
    if (!isMatch(hook.match, text)) continue;

    if (hook.action.type === 'inject') {
      injections.push(hook.action.value);
    } else if (hook.action.type === 'notify') {
      notices.push(hook.action.value);
    }
  }

  return { injections, notices };
}
