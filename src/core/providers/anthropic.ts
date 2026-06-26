// Anthropic (Claude) provider adapter — Messages API with streaming + tools.

import type {
  ChatRequest,
  ProviderAdapter,
  StreamDelta,
  ToolDef,
} from '@/src/core/types';
import { errorDelta, exceptionDelta, sseData } from './index';

const API_URL = 'https://api.anthropic.com/v1/messages';

type ContentBlock = Record<string, unknown>;
interface AMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

/** Maps our ChatMessage[] into Anthropic's message array (system handled separately). */
function toAnthropicMessages(req: ChatRequest): AMessage[] {
  const out: AMessage[] = [];
  for (const m of req.messages) {
    if (m.role === 'system') continue; // hoisted into the top-level `system` field
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (m.toolCalls && m.toolCalls.length > 0) {
        const blocks: ContentBlock[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
        }
        out.push({ role: 'assistant', content: blocks });
      } else {
        out.push({ role: 'assistant', content: m.content });
      }
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content },
        ],
      });
    }
  }

  // Anthropic requires alternating roles; merge adjacent same-role messages.
  const merged: AMessage[] = [];
  for (const msg of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === msg.role) {
      const a = Array.isArray(last.content)
        ? last.content
        : [{ type: 'text', text: last.content }];
      const b = Array.isArray(msg.content)
        ? msg.content
        : [{ type: 'text', text: msg.content }];
      last.content = [...a, ...b];
    } else {
      merged.push({ role: msg.role, content: msg.content });
    }
  }
  return merged;
}

function toAnthropicTools(defs: ToolDef[] | undefined) {
  return (defs ?? []).map((d) => ({
    name: d.name,
    description: d.description,
    input_schema: d.parameters,
  }));
}

async function* stream(req: ChatRequest): AsyncIterable<StreamDelta> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': req.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: 4096,
        ...(req.system ? { system: req.system } : {}),
        ...(req.temperature != null ? { temperature: req.temperature } : {}),
        stream: true,
        tools: toAnthropicTools(req.tools),
        messages: toAnthropicMessages(req),
      }),
      signal: req.signal,
    });
  } catch (err) {
    yield exceptionDelta(err);
    return;
  }

  if (!res.ok) {
    yield await errorDelta(res);
    return;
  }

  // Track which content-block index maps to which tool_use id.
  const blockIds: Record<number, string> = {};
  let finishReason = 'stop';

  try {
    for await (const data of sseData(res)) {
      if (!data) continue;
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      switch (ev.type) {
        case 'content_block_start': {
          if (ev.content_block?.type === 'tool_use') {
            const id: string = ev.content_block.id;
            const name: string = ev.content_block.name;
            blockIds[ev.index] = id;
            yield { type: 'tool_call', id, name, argsDelta: '' };
          }
          break;
        }
        case 'content_block_delta': {
          if (ev.delta?.type === 'text_delta') {
            yield { type: 'text', text: ev.delta.text };
          } else if (ev.delta?.type === 'input_json_delta') {
            const id = blockIds[ev.index];
            if (id) yield { type: 'tool_call', id, name: '', argsDelta: ev.delta.partial_json };
          }
          break;
        }
        case 'content_block_stop': {
          const id = blockIds[ev.index];
          if (id) {
            yield { type: 'tool_call_done', id };
            delete blockIds[ev.index];
          }
          break;
        }
        case 'message_delta': {
          if (ev.delta?.stop_reason) finishReason = ev.delta.stop_reason;
          break;
        }
        case 'message_stop': {
          yield { type: 'done', finishReason };
          return;
        }
        case 'error': {
          yield { type: 'error', error: JSON.stringify(ev.error ?? ev) };
          return;
        }
        default:
          break;
      }
    }
    // Stream ended without an explicit message_stop.
    yield { type: 'done', finishReason };
  } catch (err) {
    yield exceptionDelta(err);
  }
}

export const anthropicAdapter: ProviderAdapter = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  defaultModel: 'claude-sonnet-4-6',
  stream,
};
