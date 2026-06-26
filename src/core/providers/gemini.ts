// Google Gemini provider adapter — generateContent (SSE) with streaming + tools.

import type {
  ChatRequest,
  ProviderAdapter,
  StreamDelta,
  ToolDef,
} from '@/src/core/types';
import { errorDelta, exceptionDelta, sseData } from './index';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

type Part = Record<string, unknown>;
interface Content {
  role: 'user' | 'model';
  parts: Part[];
}

function toGeminiContents(req: ChatRequest): Content[] {
  const out: Content[] = [];
  for (const m of req.messages) {
    if (m.role === 'system') continue; // hoisted into systemInstruction
    if (m.role === 'user') {
      out.push({ role: 'user', parts: [{ text: m.content }] });
    } else if (m.role === 'assistant') {
      const parts: Part[] = [];
      if (m.content) parts.push({ text: m.content });
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
        }
      }
      // Gemini rejects empty parts; emit a placeholder text part if needed.
      if (parts.length === 0) parts.push({ text: '' });
      out.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      out.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: m.name ?? '',
              response: { result: m.content },
            },
          },
        ],
      });
    }
  }
  return out;
}

function toGeminiTools(defs: ToolDef[] | undefined) {
  if (!defs || defs.length === 0) return undefined;
  return [
    {
      functionDeclarations: defs.map((d) => ({
        name: d.name,
        description: d.description,
        parameters: d.parameters,
      })),
    },
  ];
}

async function* stream(req: ChatRequest): AsyncIterable<StreamDelta> {
  const url =
    `${API_BASE}/${encodeURIComponent(req.model)}:streamGenerateContent` +
    `?alt=sse&key=${encodeURIComponent(req.apiKey)}`;

  const tools = toGeminiTools(req.tools);

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
        contents: toGeminiContents(req),
        ...(tools ? { tools } : {}),
        ...(req.temperature != null
          ? { generationConfig: { temperature: req.temperature } }
          : {}),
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
      const cand = ev.candidates?.[0];
      const parts = cand?.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            yield { type: 'text', text: part.text };
          } else if (part.functionCall) {
            // Gemini delivers a complete call (no streamed argument deltas);
            // synthesize an id since the API does not provide one.
            const id = crypto.randomUUID();
            yield {
              type: 'tool_call',
              id,
              name: part.functionCall.name ?? '',
              argsDelta: JSON.stringify(part.functionCall.args ?? {}),
            };
            yield { type: 'tool_call_done', id };
          }
        }
      }
      if (cand?.finishReason) finishReason = cand.finishReason;
    }
    yield { type: 'done', finishReason };
  } catch (err) {
    yield exceptionDelta(err);
  }
}

export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  label: 'Google Gemini',
  defaultModel: 'gemini-2.0-flash',
  stream,
};
