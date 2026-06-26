// Tiny DOM helpers for the vanilla-TS side panel. No framework, no deps.

/** HTML-escape a string for safe insertion into innerHTML / attributes. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Attributes accepted by `el`. `class`/`text`/`html` are special-cased. */
type Attrs = {
  class?: string;
  text?: string;
  html?: string;
  [k: string]: string | number | boolean | undefined;
};

/**
 * Create an element with attributes and children. `class` sets className,
 * `text` sets textContent (escaped/safe), `html` sets innerHTML (caller must
 * pre-escape). Any other attr becomes a DOM attribute (booleans toggle).
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'html') node.innerHTML = String(value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** Remove all children of a node. */
export function clear(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** Truncate a string to `max` chars, appending an ellipsis when cut. */
export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}
