// @-mention parsing and resolution.
//
// Users can reference pages inline with three token forms:
//   @active        → the currently active tab
//   @tab:<number>  → a specific tab by id
//   @url:<url>     → an arbitrary URL (runs until whitespace)
//
// parseMentions extracts and de-duplicates these. resolveMentions turns them
// into a compact text block to prepend to the user's message so the model has
// the referenced page content as context.

import type { Mention } from '@/src/core/types';

/** Max characters of page text included per referenced page. */
const MAX_PAGE_TEXT = 6000;

// Single regex scanning all three forms. Order in the alternation matters so
// that `@tab:`/`@url:` win over the bare `@active` branch. The url branch
// captures everything up to the next whitespace character.
const MENTION_RE = /@tab:(\d+)|@url:(\S+)|@active\b/g;

/**
 * Scan free text for @active / @tab:<id> / @url:<url> tokens.
 * Returns a de-duplicated list of Mentions in first-seen order. tab/url
 * fields beyond what the token carries (e.g. tab title) are left empty here —
 * resolveMentions fills real metadata via the readPage callback.
 */
export function parseMentions(text: string): Mention[] {
  const out: Mention[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) {
    const [token, tabIdStr, url] = match;
    let mention: Mention;
    let key: string;
    if (tabIdStr !== undefined) {
      mention = { kind: 'tab', tabId: Number(tabIdStr), title: '', url: '' };
      key = `tab:${tabIdStr}`;
    } else if (url !== undefined) {
      mention = { kind: 'url', url };
      key = `url:${url}`;
    } else {
      // Matched @active.
      mention = { kind: 'active' };
      key = 'active';
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mention);
  }
  return out;
}

/** Truncate text to ~max chars, appending an ellipsis marker when cut. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[truncated]`;
}

/**
 * Resolve mentions to a context block string suitable for prepending to a user
 * message. For tab/active mentions, `readPage(tabId)` is invoked to fetch the
 * page's title/url/text. For url mentions there is no tab, so we emit a simple
 * reference line. Failures (e.g. a closed tab) never throw — they are skipped
 * with a short note. Returns "" when there are no mentions.
 */
export async function resolveMentions(
  mentions: Mention[],
  readPage: (tabId: number) => Promise<{ title: string; url: string; text: string }>,
): Promise<string> {
  if (mentions.length === 0) return '';

  const blocks: string[] = [];
  for (const m of mentions) {
    if (m.kind === 'url') {
      // No backing tab; reference the URL so the model knows it was cited.
      blocks.push(`[Referenced URL: ${m.url}]`);
      continue;
    }

    // 'active' uses the caller-resolved active tab (sentinel -1); the readPage
    // implementation is responsible for mapping that to the active tab id.
    const tabId = m.kind === 'tab' ? m.tabId : -1;
    try {
      const page = await readPage(tabId);
      const header =
        m.kind === 'tab'
          ? `[Referenced page (tab ${m.tabId}): ${page.title} ${page.url}]`
          : `[Referenced page (active tab): ${page.title} ${page.url}]`;
      blocks.push(`${header}\n${truncate(page.text, MAX_PAGE_TEXT)}`);
    } catch (err) {
      const label = m.kind === 'tab' ? `tab ${m.tabId}` : 'active tab';
      const reason = err instanceof Error ? err.message : String(err);
      blocks.push(`[Referenced ${label} could not be read: ${reason}]`);
    }
  }

  return blocks.join('\n\n');
}
