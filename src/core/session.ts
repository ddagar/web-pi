// Tree-structured chat sessions, persisted to chrome.storage.local.
//
// A Session is a DAG-of-messages keyed by node id. Each node points at its
// parent; `headId` is the active leaf, and the path root→head is the live
// transcript. Appending a message creates a new leaf whose parent is the old
// head. This makes branching/regeneration cheap later on (just move `headId`),
// while normal linear use is a single root→leaf chain.

import type { ChatMessage, Session, SessionNode } from '@/src/core/types';
import { STORAGE_KEYS } from '@/src/core/constants';

/** Create a fresh, empty session with no messages (headId null). */
export function newSession(): Session {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: 'New chat',
    nodes: {},
    headId: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Walk from the root down to the current head, collecting messages in order.
 * Returns [] when the session is empty. Builds the chain by following
 * parentId links up from head, then reverses to root→head order.
 */
export function pathMessages(s: Session): ChatMessage[] {
  const out: ChatMessage[] = [];
  let cursor: string | null = s.headId;
  // Guard against accidental cycles / dangling ids by tracking visited nodes.
  const seen = new Set<string>();
  while (cursor !== null) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const node: SessionNode | undefined = s.nodes[cursor];
    if (!node) break;
    out.push(node.message);
    cursor = node.parentId;
  }
  out.reverse();
  return out;
}

/**
 * Append a message as a new leaf under the current head and advance head to it.
 * Returns a NEW Session object (does not mutate the input); the new node's
 * parentId is the previous head, and updatedAt is bumped.
 */
export function appendMessage(s: Session, m: ChatMessage): Session {
  const now = Date.now();
  const node: SessionNode = {
    id: crypto.randomUUID(),
    parentId: s.headId,
    message: m,
    createdAt: now,
  };
  return {
    ...s,
    nodes: { ...s.nodes, [node.id]: node },
    headId: node.id,
    updatedAt: now,
  };
}

/**
 * Load the persisted session from storage, or create a fresh one if none
 * exists (or the stored value is malformed).
 */
export async function loadSession(): Promise<Session> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.session);
  const stored = raw[STORAGE_KEYS.session] as Session | undefined;
  if (stored && typeof stored === 'object' && stored.nodes && typeof stored.id === 'string') {
    return stored;
  }
  return newSession();
}

/** Persist the whole session under STORAGE_KEYS.session. */
export async function saveSession(s: Session): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.session]: s });
}

/** Replace the stored session with a fresh empty one and return it. */
export async function resetSession(): Promise<Session> {
  const s = newSession();
  await saveSession(s);
  return s;
}
