// Messages area: renders the transcript and the live agent stream.
//
// Two modes coexist:
//  - renderTranscript() rebuilds the whole list from a ChatMessage[] (called on
//    initial load and whenever a fresh `state` arrives).
//  - The live* methods append/extend entries during a streaming turn.

import type { ChatMessage, ToolCall, ToolResult } from '@/src/core/types';
import { clear, el, truncate } from './dom';
import { renderMarkdown } from './markdown';

export class MessagesView {
  private container: HTMLElement;
  /** The assistant bubble currently being streamed into, if any. */
  private liveBubble: HTMLElement | null = null;
  private liveText = '';
  /** When true, tool-call/result activity log entries are suppressed. */
  private hideLogs = false;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  /** Toggle whether the tool activity log is shown. */
  setHideLogs(value: boolean): void {
    this.hideLogs = value;
  }

  /** Scroll to the bottom (latest message). */
  private scroll(): void {
    this.container.scrollTop = this.container.scrollHeight;
  }

  /** Rebuild the entire transcript and drop any live-stream state. */
  renderTranscript(messages: ChatMessage[]): void {
    clear(this.container);
    this.liveBubble = null;
    this.liveText = '';

    if (messages.length === 0) {
      this.container.append(
        el('div', { class: 'empty', text: 'Web-Pi ready. Ask anything, or type / for commands.' }),
      );
      return;
    }

    for (const msg of messages) {
      if (msg.role === 'user') {
        this.container.append(this.bubble('user', msg.content));
      } else if (msg.role === 'assistant') {
        if (msg.content.trim()) this.container.append(this.bubble('assistant', msg.content));
        if (!this.hideLogs) {
          for (const call of msg.toolCalls ?? []) this.container.append(this.toolCallEl(call));
        }
      } else if (msg.role === 'tool') {
        if (this.hideLogs) continue;
        this.container.append(
          this.toolResultEl({ toolCallId: msg.toolCallId ?? '', content: msg.content }, msg.name),
        );
      } else if (msg.role === 'system') {
        this.container.append(this.systemEl(msg.content, 'system'));
      }
    }
    this.scroll();
  }

  /** Optimistically show the just-submitted user message. */
  appendUser(text: string): void {
    this.container.append(this.bubble('user', text));
    this.scroll();
  }

  /** Begin a new assistant bubble for the live stream. */
  assistantStart(): void {
    this.liveText = '';
    this.liveBubble = this.bubble('assistant', '');
    this.container.append(this.liveBubble);
    this.scroll();
  }

  /** Append streamed text to the current assistant bubble (lazily creating it). */
  delta(text: string): void {
    if (!this.liveBubble) this.assistantStart();
    this.liveText += text;
    const body = this.liveBubble!.querySelector('.body');
    if (body) body.innerHTML = renderMarkdown(this.liveText);
    this.scroll();
  }

  /** Append a compact tool-call entry. Ends the current assistant bubble. */
  toolCall(call: ToolCall): void {
    // End the live bubble either way so post-tool text starts a fresh one.
    this.liveBubble = null;
    if (this.hideLogs) return;
    this.container.append(this.toolCallEl(call));
    this.scroll();
  }

  /** Append a collapsible tool-result entry. */
  toolResult(result: ToolResult, name?: string): void {
    if (this.hideLogs) return;
    this.container.append(this.toolResultEl(result, name));
    this.scroll();
  }

  /** Append a system/notice/error line. */
  system(text: string, kind: 'notice' | 'error' | 'system'): void {
    this.container.append(this.systemEl(text, kind));
    this.scroll();
  }

  // ── element builders ──────────────────────────────────────────────────────

  private bubble(role: 'user' | 'assistant', content: string): HTMLElement {
    const label = role === 'user' ? 'you' : 'web-pi';
    return el('div', { class: `msg ${role}` }, [
      el('div', { class: 'role', text: label }),
      el('div', { class: 'body', html: renderMarkdown(content) }),
    ]);
  }

  private toolCallEl(call: ToolCall): HTMLElement {
    let args = '';
    try {
      args = JSON.stringify(call.arguments);
    } catch {
      args = String(call.arguments);
    }
    const text = `▸ ${call.name}(${truncate(args, 140)})`;
    return el('div', { class: 'tool-call', title: call.name, text });
  }

  private toolResultEl(result: ToolResult, name?: string): HTMLElement {
    const isError = result.isError === true;
    const summaryText = `${isError ? '✗' : '◂'} ${name ?? 'result'}: ${truncate(
      result.content.replace(/\s+/g, ' '),
      72,
    )}`;
    const details = el('details', { class: `tool-result${isError ? ' error' : ''}` }, [
      el('summary', { text: summaryText }),
      el('pre', { text: result.content }),
    ]);
    return details;
  }

  private systemEl(text: string, kind: 'notice' | 'error' | 'system'): HTMLElement {
    return el('div', { class: `system-line ${kind}`, html: renderMarkdown(text) });
  }
}
