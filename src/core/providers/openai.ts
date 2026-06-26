// OpenAI provider adapter — Chat Completions API with streaming + tools.
//
// The streaming core is shared with the openai-compatible adapter via
// `streamOpenAI`, which simply takes an explicit base URL.

import type {
  ChatRequest,
  ProviderAdapter,
  StreamDelta,
  ToolDef,
} from '@/src/core/types';
import { errorDelta, exceptionDelta, sseData } from './index';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

interface OAToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
interface OAMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OAToolCall[];
  tool_call_id?: string;
}

function toOpenAIMessages(req: ChatRequest): OAMessage[] {
  const out: OAMessage[] = [];
  if (req.system) out.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    if (m.role === 'system') {
      out.push({ role: 'system', content: m.content });
    } else if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (m.toolCalls && m.toolCalls.length > 0) {
        out.push({
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        });
      } else {
        out.push({ role: 'assistant', content: m.content });
      }
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    }
  }
  return out;
}

function toOpenAITools(defs: ToolDef[] | undefined) {
  return (defs ?? []).map((d) => ({
    type: 'function' as const,
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}

/** Shared OpenAI-shaped streaming implementation (also used by openai-compatible). */
export async function* streamOpenAI(
  req: ChatRequest,
  baseURL: string,
): AsyncIterable<StreamDelta> {
  const tools = toOpenAITools(req.tools);
  let res: Response;
  try {
    res = await fetch(`${baseURL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${req.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: req.model,
        stream: true,
        ...(req.temperature != null ? { temperature: req.temperature } : {}),
        messages: toOpenAIMessages(req),
        ...(tools.length > 0 ? { tools } : {}),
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

  // tool_calls arrive incrementally, keyed by their array index in the delta.
  const byIndex: Record<number, string> = {};
  const order: string[] = [];
  let finishReason = 'stop';

  try {
    for await (const data of sseData(res)) {
      if (!data) continue;
      if (data === '[DONE]') break;
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      const choice = ev.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta;

      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        yield { type: 'text', text: delta.content };
      }

      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx: number = typeof tc.index === 'number' ? tc.index : 0;
          const existing = byIndex[idx];
          if (!existing) {
            // First fragment for this index — establish the id + name.
            const id: string = tc.id ?? crypto.randomUUID();
            byIndex[idx] = id;
            order.push(id);
            yield {
              type: 'tool_call',
              id,
              name: tc.function?.name ?? '',
              argsDelta: tc.function?.arguments ?? '',
            };
          } else if (tc.function?.arguments != null) {
            yield { type: 'tool_call', id: existing, name: '', argsDelta: tc.function.arguments };
          }
        }
      }

      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    // OpenAI has no per-tool "done" event; close out every tracked tool call.
    for (const id of order) yield { type: 'tool_call_done', id };
    yield { type: 'done', finishReason };
  } catch (err) {
    yield exceptionDelta(err);
  }
}

function stream(req: ChatRequest): AsyncIterable<StreamDelta> {
  return streamOpenAI(req, req.baseURL || DEFAULT_BASE_URL);
}

export const openaiAdapter: ProviderAdapter = {
  id: 'openai',
  label: 'OpenAI',
  defaultModel: 'gpt-4o',
  stream,
};
