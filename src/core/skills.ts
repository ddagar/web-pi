// Skills: progressively-loaded capability packages (instructions + bundled tools).
//
// A Skill is loaded into context only when activated — either explicitly via the
// `use_skill` meta-tool, or automatically when the active tab URL matches its
// `autoUrlPattern`. `buildSystemPrompt` assembles the full system prompt from the
// base prompt, standing instructions, site instructions, the enabled-skills menu,
// and any auto-activated skills' full instructions. Everything here is pure and
// deterministic except the storage helpers.

import type { Settings, Skill } from '@/src/core/types';
import { STORAGE_KEYS } from '@/src/core/constants';

/**
 * Test a substring/regex pattern against a URL.
 * Tries the pattern as a case-insensitive RegExp first; if it is not a valid
 * regex (throws), falls back to a case-insensitive substring test. Never throws:
 * an empty pattern or undefined url is treated as no match.
 */
export function isUrlMatch(pattern: string | undefined, url: string | undefined): boolean {
  if (!pattern || !url) return false;
  try {
    return new RegExp(pattern, 'i').test(url);
  } catch {
    return url.toLowerCase().includes(pattern.toLowerCase());
  }
}

/** Narrow an unknown value to a Skill (defensive validation for stored data). */
function isSkill(v: unknown): v is Skill {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    typeof s.name === 'string' &&
    typeof s.description === 'string' &&
    typeof s.instructions === 'string' &&
    typeof s.enabled === 'boolean' &&
    typeof s.createdAt === 'number'
  );
}

/** Load all persisted skills; returns [] when none exist or the data is malformed. */
export async function loadSkills(): Promise<Skill[]> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.skills);
  const stored = raw[STORAGE_KEYS.skills];
  if (!Array.isArray(stored)) return [];
  return stored.filter(isSkill);
}

/** Persist the full list of skills under STORAGE_KEYS.skills. */
export async function saveSkills(skills: Skill[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.skills]: skills });
}

/**
 * Enabled skills whose `autoUrlPattern` is non-empty and matches `url`.
 * Returns [] when `url` is undefined. Never throws on a bad pattern.
 */
export function matchSkills(skills: Skill[], url: string | undefined): Skill[] {
  if (!url) return [];
  return skills.filter((s) => s.enabled && isUrlMatch(s.autoUrlPattern, url));
}

/**
 * Assemble the system prompt, in order, joined by blank lines (empty parts skipped):
 *   1. base
 *   2. settings.instructions (global standing instructions)
 *   3. matching settings.siteInstructions for activeUrl
 *   4. a compact menu of ENABLED skills (omitted entirely when none are enabled)
 *   5. full instructions for skills auto-matched by activeUrl
 *   6. each injections string (hook / staged context)
 * Pure and deterministic.
 */
export function buildSystemPrompt(
  base: string,
  settings: Settings,
  skills: Skill[],
  activeUrl: string | undefined,
  injections?: string[],
): string {
  const parts: string[] = [];

  // 1. Base prompt.
  if (base.trim()) parts.push(base.trim());

  // 2. Global standing instructions.
  if (settings.instructions && settings.instructions.trim()) {
    parts.push(settings.instructions.trim());
  }

  // 3. Per-site instructions whose pattern matches the active URL.
  for (const si of settings.siteInstructions ?? []) {
    if (isUrlMatch(si.pattern, activeUrl) && si.instructions.trim()) {
      parts.push(si.instructions.trim());
    }
  }

  // 4. Compact menu of enabled skills.
  const enabled = skills.filter((s) => s.enabled);
  if (enabled.length > 0) {
    const lines = enabled.map((s) => {
      const auto = s.autoUrlPattern ? ' (auto)' : '';
      return `- ${s.name}: ${s.description}${auto}`;
    });
    parts.push(
      `Available skills (call use_skill to load one):\n${lines.join('\n')}`,
    );
  }

  // 5. Full instructions for auto-activated skills.
  for (const s of matchSkills(skills, activeUrl)) {
    parts.push(`Active skill: ${s.name}\n${s.instructions}`);
  }

  // 6. Hook / staged-context injections.
  for (const inj of injections ?? []) {
    if (inj && inj.trim()) parts.push(inj.trim());
  }

  return parts.join('\n\n');
}
