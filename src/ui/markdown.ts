// Minimal, dependency-free markdown → HTML.
//
// Supports: fenced code blocks (```), inline `code`, **bold**, *italic*, and
// preserves whitespace/newlines. Everything is HTML-escaped first, so the
// output is safe to assign to innerHTML. This is intentionally tiny — the goal
// is readable agent output, not full CommonMark.

import { escapeHtml } from './dom';

/** Apply inline formatting to an ALREADY-escaped fragment. */
function inline(escaped: string): string {
  return (
    escaped
      // `inline code`
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      // **bold**
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      // *italic* (avoid matching the leftovers of bold)
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  );
}

/**
 * Render markdown text to a safe HTML string. Fenced code blocks are extracted
 * first (and only escaped, never inline-formatted); the remaining text is
 * escaped, inline-formatted, and has newlines turned into <br>.
 */
export function renderMarkdown(text: string): string {
  const parts: string[] = [];
  const fence = /```(\w+)?\n?([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text)) !== null) {
    // Text before this code block.
    const before = text.slice(last, m.index);
    if (before) parts.push(inline(escapeHtml(before)).replace(/\n/g, '<br>'));
    // The code block itself (escaped, no inline formatting).
    const code = m[2] ?? '';
    parts.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
    last = fence.lastIndex;
  }
  const tail = text.slice(last);
  if (tail) parts.push(inline(escapeHtml(tail)).replace(/\n/g, '<br>'));
  return parts.join('');
}
