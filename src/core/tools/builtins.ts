// Built-in primitive tools.
// BUILTIN_DEFS describes each allowlisted primitive (PRIMITIVES) to the model,
// and runPrimitive() actually executes a primitive call. DOM primitives are
// forwarded to the content script; browser primitives run here via chrome.*.

import { PRIMITIVES, STORAGE_KEYS } from '@/src/core/constants';
import type { JSONSchema, ToolDef } from '@/src/core/types';

/** Context the registry/agent passes so primitives can resolve the active tab. */
export interface PrimitiveContext {
  getActiveTabId(): Promise<number>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Agent-opened tab registry
//
// We track every tab the agent opens so it can clean up its own scratch tabs
// without ever touching the user's tabs. State lives in chrome.storage.session
// (ephemeral, cleared when the browser closes) so it survives service-worker
// restarts within a session. Keyed by tab id.
// ─────────────────────────────────────────────────────────────────────────────

interface TrackedTab {
  temporary: boolean;
  openedAt: number;
  url: string;
}

async function readTrackedTabs(): Promise<Record<string, TrackedTab>> {
  const s = await chrome.storage.session.get(STORAGE_KEYS.openedTabs);
  return (s[STORAGE_KEYS.openedTabs] as Record<string, TrackedTab> | undefined) ?? {};
}

async function writeTrackedTabs(map: Record<string, TrackedTab>): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.openedTabs]: map });
}

/** Record a tab the agent opened. */
export async function trackTab(tabId: number, temporary: boolean, url: string): Promise<void> {
  const map = await readTrackedTabs();
  map[String(tabId)] = { temporary, openedAt: Date.now(), url };
  await writeTrackedTabs(map);
}

/** Forget a tab (e.g. after closing it, or when the user closes it). */
export async function untrackTab(tabId: number): Promise<void> {
  const map = await readTrackedTabs();
  if (map[String(tabId)]) {
    delete map[String(tabId)];
    await writeTrackedTabs(map);
  }
}

/** Primitives that operate on page DOM and run inside the content script. */
const DOM_PRIMITIVES = new Set<string>([
  'read_page',
  'query',
  'click',
  'fill',
  'extract',
  'scroll',
  'wait_for',
]);

/** Reusable optional-tabId schema fragment. */
const TAB_ID_PROP = {
  tabId: {
    type: 'number',
    description: 'Target tab id. Defaults to the active tab when omitted.',
  },
} as const;

function schema(properties: Record<string, unknown>, required: string[] = []): JSONSchema {
  return { type: 'object', properties, required };
}

// One ToolDef per primitive name, in PRIMITIVES order.
export const BUILTIN_DEFS: ToolDef[] = [
  {
    name: 'read_page',
    description:
      'Read the current page: returns its title, url, and a cleaned plain-text rendering of the visible content. Use this to understand what is on a page before acting.',
    parameters: schema({ ...TAB_ID_PROP }),
  },
  {
    name: 'query',
    description:
      'Find elements matching a CSS selector on the page. Returns a list of matches with their tag, visible text, and key attributes. Useful to discover what to click or fill.',
    parameters: schema(
      {
        selector: { type: 'string', description: 'CSS selector to match elements.' },
        ...TAB_ID_PROP,
      },
      ['selector'],
    ),
  },
  {
    name: 'click',
    description:
      'Click the first element matching a CSS selector (e.g. a button or link). Throws if no element matches.',
    parameters: schema(
      {
        selector: { type: 'string', description: 'CSS selector of the element to click.' },
        ...TAB_ID_PROP,
      },
      ['selector'],
    ),
  },
  {
    name: 'fill',
    description:
      'Set the value of the first input/textarea/contenteditable matching a CSS selector and dispatch input/change events.',
    parameters: schema(
      {
        selector: { type: 'string', description: 'CSS selector of the field to fill.' },
        value: { type: 'string', description: 'Text value to enter into the field.' },
        ...TAB_ID_PROP,
      },
      ['selector', 'value'],
    ),
  },
  {
    name: 'extract',
    description:
      'Extract data from all elements matching a CSS selector. By default returns each element\'s text content; pass an attribute name to read that attribute instead (e.g. "href").',
    parameters: schema(
      {
        selector: { type: 'string', description: 'CSS selector to match elements.' },
        attribute: {
          type: 'string',
          description: 'Optional attribute to read instead of text content (e.g. "href", "src").',
        },
        ...TAB_ID_PROP,
      },
      ['selector'],
    ),
  },
  {
    name: 'scroll',
    description:
      'Scroll the page. Use "to" for top/bottom, "selector" to scroll an element into view, or "by" to scroll by a pixel amount.',
    parameters: schema({
      to: {
        type: 'string',
        enum: ['top', 'bottom'],
        description: 'Scroll to the top or bottom of the page.',
      },
      selector: {
        type: 'string',
        description: 'Optional CSS selector to scroll into view.',
      },
      by: {
        type: 'number',
        description: 'Optional number of pixels to scroll vertically (positive = down).',
      },
      ...TAB_ID_PROP,
    }),
  },
  {
    name: 'wait_for',
    description:
      'Wait until an element matching a CSS selector appears in the DOM, up to a timeout. Useful after navigation or async content loads.',
    parameters: schema(
      {
        selector: { type: 'string', description: 'CSS selector to wait for.' },
        timeoutMs: {
          type: 'number',
          description: 'Maximum time to wait in milliseconds (default 5000).',
        },
        ...TAB_ID_PROP,
      },
      ['selector'],
    ),
  },
  {
    name: 'navigate',
    description: 'Navigate a tab to a URL (replaces the current page in that tab).',
    parameters: schema(
      {
        url: { type: 'string', description: 'The URL to navigate to.' },
        ...TAB_ID_PROP,
      },
      ['url'],
    ),
  },
  {
    name: 'open_tab',
    description:
      'Open a new browser tab at a URL. Returns the new tab id. The tab is tracked as temporary by default (so you can clean it up with close_temp_tabs); pass temporary:false for a tab the user should keep.',
    parameters: schema(
      {
        url: { type: 'string', description: 'The URL to open.' },
        active: {
          type: 'boolean',
          description: 'Whether to focus the new tab (default true).',
        },
        temporary: {
          type: 'boolean',
          description:
            'Whether this is a scratch tab for temporary work (default true). Temporary tabs are closed by close_temp_tabs.',
        },
      },
      ['url'],
    ),
  },
  {
    name: 'list_tabs',
    description:
      'List all open browser tabs with their id, title, url, and active state, plus openedByAgent and temporary flags indicating which tabs you opened.',
    parameters: schema({}),
  },
  {
    name: 'close_tab',
    description:
      'Close a browser tab by id. Prefer closing tabs you opened for temporary work; do not close tabs the user opened or wants kept.',
    parameters: schema(
      { tabId: { type: 'number', description: 'The id of the tab to close.' } },
      ['tabId'],
    ),
  },
  {
    name: 'close_temp_tabs',
    description:
      'Close all tabs you opened for temporary/scratch work (tracked as temporary). Leaves the user\'s tabs and any tabs opened with temporary:false untouched. Returns the ids closed.',
    parameters: schema({}),
  },
  {
    name: 'screenshot',
    description:
      'Capture a screenshot of the visible area of the active tab. Returns a data URL (may be large).',
    parameters: schema({}),
  },
  {
    name: 'http_fetch',
    description:
      'Perform an HTTP request from the background (not subject to page CORS). Returns status and the response body text (truncated).',
    parameters: schema(
      {
        url: { type: 'string', description: 'The URL to request.' },
        method: { type: 'string', description: 'HTTP method (default GET).' },
        headers: {
          type: 'object',
          description: 'Optional request headers as a string map.',
        },
        body: { type: 'string', description: 'Optional request body (for POST/PUT/etc).' },
      },
      ['url'],
    ),
  },
];

const HTTP_TEXT_LIMIT = 12000;

/**
 * Execute a single primitive by name.
 * DOM primitives are forwarded to the content script in the target tab; browser
 * primitives run directly via chrome.* APIs. Throws on unknown primitive.
 */
export async function runPrimitive(
  name: string,
  args: Record<string, unknown>,
  ctx: PrimitiveContext,
): Promise<unknown> {
  // DOM primitives: resolve tab and forward to the content script.
  if (DOM_PRIMITIVES.has(name)) {
    const tabId =
      typeof args.tabId === 'number' ? (args.tabId as number) : await ctx.getActiveTabId();
    return await chrome.tabs.sendMessage(tabId, {
      type: 'web-pi:primitive',
      primitive: name,
      args,
    });
  }

  switch (name) {
    case 'navigate': {
      const url = String(args.url);
      const tabId =
        typeof args.tabId === 'number' ? (args.tabId as number) : await ctx.getActiveTabId();
      const tab = await chrome.tabs.update(tabId, { url });
      return { ok: true, tabId: tab?.id ?? tabId, url };
    }

    case 'open_tab': {
      const url = String(args.url);
      const active = args.active === undefined ? true : Boolean(args.active);
      const temporary = args.temporary === undefined ? true : Boolean(args.temporary);
      const tab = await chrome.tabs.create({ url, active });
      if (typeof tab.id === 'number') await trackTab(tab.id, temporary, url);
      return { ok: true, tabId: tab.id, url, temporary };
    }

    case 'list_tabs': {
      const [tabs, tracked] = await Promise.all([chrome.tabs.query({}), readTrackedTabs()]);
      return tabs.map((t) => {
        const meta = t.id !== undefined ? tracked[String(t.id)] : undefined;
        return {
          id: t.id,
          title: t.title,
          url: t.url,
          active: t.active,
          openedByAgent: meta !== undefined,
          temporary: meta?.temporary ?? false,
        };
      });
    }

    case 'close_tab': {
      if (typeof args.tabId !== 'number') {
        throw new Error('close_tab: "tabId" (number) is required.');
      }
      const tabId = args.tabId;
      await chrome.tabs.remove(tabId);
      await untrackTab(tabId);
      return { ok: true, closed: [tabId] };
    }

    case 'close_temp_tabs': {
      const tracked = await readTrackedTabs();
      const ids = Object.entries(tracked)
        .filter(([, meta]) => meta.temporary)
        .map(([id]) => Number(id))
        .filter((id) => Number.isFinite(id));
      const closed: number[] = [];
      for (const id of ids) {
        try {
          await chrome.tabs.remove(id);
          closed.push(id);
        } catch {
          // Tab may already be gone; drop it from tracking regardless.
        }
        await untrackTab(id);
      }
      return { ok: true, closed };
    }

    case 'screenshot': {
      const dataUrl = await chrome.tabs.captureVisibleTab();
      return { dataUrl };
    }

    case 'http_fetch': {
      const url = String(args.url);
      const method = typeof args.method === 'string' ? args.method : 'GET';
      const headers =
        args.headers && typeof args.headers === 'object'
          ? (args.headers as Record<string, string>)
          : undefined;
      const body = typeof args.body === 'string' ? args.body : undefined;
      const res = await fetch(url, { method, headers, body });
      const fullText = await res.text();
      const text =
        fullText.length > HTTP_TEXT_LIMIT
          ? fullText.slice(0, HTTP_TEXT_LIMIT) + '\n…[truncated]'
          : fullText;
      return { status: res.status, ok: res.ok, text };
    }

    default:
      throw new Error(`Unknown primitive: ${name}`);
  }
}

/** Set of valid primitive names for quick membership checks elsewhere. */
export const PRIMITIVE_NAMES = new Set<string>(PRIMITIVES);
