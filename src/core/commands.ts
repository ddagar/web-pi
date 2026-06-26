// Custom slash commands: persisted templates that expand into prompts.

import { Command } from '@/src/core/types';
import { STORAGE_KEYS } from '@/src/core/constants';

/** Load all persisted commands (defaults to []). */
export async function loadCommands(): Promise<Command[]> {
  const got = await chrome.storage.local.get(STORAGE_KEYS.commands);
  const raw = got[STORAGE_KEYS.commands];
  return Array.isArray(raw) ? (raw as Command[]) : [];
}

/** Persist the full set of commands. */
export async function saveCommands(commands: Command[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.commands]: commands });
}

/** Case-insensitive lookup by name; a leading "/" on the query is ignored. */
export function findCommand(commands: Command[], name: string): Command | undefined {
  const needle = name.replace(/^\//, '').trim().toLowerCase();
  return commands.find((c) => c.name.replace(/^\//, '').trim().toLowerCase() === needle);
}

/**
 * Expand a command into a prompt by substituting `$ARGS`.
 * Replaces every occurrence of `$ARGS` with the trimmed args.
 * If the template contains no `$ARGS`, appends " " + args when args is non-empty.
 */
export function expandCommand(cmd: Command, args: string): string {
  const trimmed = args.trim();
  if (cmd.template.includes('$ARGS')) {
    return cmd.template.split('$ARGS').join(trimmed);
  }
  return trimmed ? `${cmd.template} ${trimmed}` : cmd.template;
}
