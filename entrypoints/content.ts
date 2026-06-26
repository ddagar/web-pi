// Web-Pi content script: executes DOM primitives on behalf of the background.
// The background calls chrome.tabs.sendMessage(tabId, { type: "web-pi:primitive", primitive, args })
// and we reply with the JSON-serializable result (or { error }).

interface PrimitiveMessage {
  type: 'web-pi:primitive';
  primitive: string;
  args: Record<string, unknown>;
}

/** Type guard for the only message shape we handle. */
function isPrimitiveMessage(msg: unknown): msg is PrimitiveMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    (msg as { type?: unknown }).type === 'web-pi:primitive'
  );
}

/** Describe a single element for the model. */
function describeElement(el: Element, index: number) {
  const text = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return {
    index,
    tag: el.tagName.toLowerCase(),
    text: text.trim().slice(0, 200),
    href: el.getAttribute('href') ?? undefined,
    id: el.id || undefined,
    classes: el.className && typeof el.className === 'string' ? el.className : undefined,
  };
}

/** Execute one DOM primitive and return a JSON-serializable result. Throws on failure. */
async function runDomPrimitive(
  primitive: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (primitive) {
    case 'read_page': {
      return {
        title: document.title,
        url: location.href,
        text: document.body?.innerText?.slice(0, 12000) ?? '',
      };
    }

    case 'query': {
      const selector = String(args.selector ?? '');
      const nodes = Array.from(document.querySelectorAll(selector)).slice(0, 50);
      return nodes.map((el, i) => describeElement(el, i));
    }

    case 'click': {
      const selector = String(args.selector ?? '');
      const el = document.querySelector(selector);
      if (!el) throw new Error(`No element found for selector: ${selector}`);
      el.scrollIntoView({ block: 'center' });
      (el as HTMLElement).click();
      return { clicked: true, selector };
    }

    case 'fill': {
      const selector = String(args.selector ?? '');
      const value = String(args.value ?? '');
      const el = document.querySelector(selector);
      if (!el) throw new Error(`No element found for selector: ${selector}`);
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.value = value;
      } else if ((el as HTMLElement).isContentEditable) {
        (el as HTMLElement).textContent = value;
      } else {
        throw new Error(`Element is not fillable: ${selector}`);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { filled: true };
    }

    case 'extract': {
      const selector = String(args.selector ?? '');
      const attribute = args.attribute != null ? String(args.attribute) : undefined;
      const nodes = Array.from(document.querySelectorAll(selector)).slice(0, 200);
      return nodes.map((el) =>
        attribute ? el.getAttribute(attribute) : (el as HTMLElement).innerText.trim(),
      );
    }

    case 'scroll': {
      const selector = args.selector != null ? String(args.selector) : undefined;
      const to = args.to != null ? String(args.to) : undefined;
      const by = args.by != null ? Number(args.by) : undefined;
      if (selector) {
        const el = document.querySelector(selector);
        if (!el) throw new Error(`No element found for selector: ${selector}`);
        el.scrollIntoView({ block: 'center' });
      } else if (to === 'bottom') {
        window.scrollTo(0, document.body.scrollHeight);
      } else if (to === 'top') {
        window.scrollTo(0, 0);
      } else if (by != null && !Number.isNaN(by)) {
        window.scrollBy(0, by);
      }
      return { scrolled: true };
    }

    case 'wait_for': {
      const selector = String(args.selector ?? '');
      const timeoutMs = args.timeoutMs != null ? Number(args.timeoutMs) : 5000;
      const start = Date.now();
      return await new Promise<{ found: boolean }>((resolve) => {
        const check = () => {
          if (document.querySelector(selector)) {
            resolve({ found: true });
          } else if (Date.now() - start >= timeoutMs) {
            resolve({ found: false });
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      });
    }

    default:
      throw new Error(`Unknown DOM primitive: ${primitive}`);
  }
}

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      // Ignore anything that isn't a primitive request.
      if (!isPrimitiveMessage(message)) return undefined;

      runDomPrimitive(message.primitive, message.args ?? {})
        .then((result) => sendResponse(result))
        .catch((err: unknown) =>
          sendResponse({ error: err instanceof Error ? err.message : String(err) }),
        );

      // Keep the response channel open for the async work above.
      return true;
    });
  },
});
