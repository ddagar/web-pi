// Web-Pi agent loop. Drives a single user turn: streams from the provider,
// dispatches any requested tool calls through the registry, feeds results back,
// and repeats until the model stops requesting tools (or limits are hit).

import { resolveProvider } from '@/src/core/providers';
import { DEFAULT_SYSTEM_PROMPT, MAX_AGENT_STEPS } from '@/src/core/constants';
import type {
  ChatMessage,
  ChatRequest,
  Settings,
  ToolCall,
  ToolResult,
} from '@/src/core/types';
import type { ToolRegistry } from '@/src/core/tools/registry';

export interface AgentCallbacks {
  onAssistantStart(): void;
  onText(t: string): void;
  onToolCall(c: ToolCall): void;
  onToolResult(r: ToolResult): void;
  onError(e: string): void;
}

/** Accumulator for a single streamed tool call. */
interface PendingCall {
  name: string;
  args: string;
}

/**
 * Run one agent turn to completion.
 * Returns the messages appended during this turn (assistant + tool messages).
 */
export async function runAgentTurn(opts: {
  settings: Settings;
  registry: ToolRegistry;
  messages: ChatMessage[];
  signal: AbortSignal;
  cb: AgentCallbacks;
  /** Fully assembled system prompt (skills/instructions). Falls back to settings/default. */
  system?: string;
}): Promise<ChatMessage[]> {
  const { settings, registry, signal, cb } = opts;

  const resolved = resolveProvider(settings);
  const adapter = resolved.adapter;
  const system = opts.system ?? (settings.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT);

  // Live transcript we extend as the loop runs.
  const working: ChatMessage[] = [...opts.messages];
  // Only the messages produced this turn, returned to the caller.
  const appended: ChatMessage[] = [];

  for (let step = 0; step < MAX_AGENT_STEPS; step++) {
    if (signal.aborted) break;

    cb.onAssistantStart();

    const req: ChatRequest = {
      model: resolved.model || adapter.defaultModel,
      system,
      messages: working,
      // Recomputed each step so skills activated mid-turn add their tools.
      tools: registry.defs(),
      apiKey: resolved.apiKey,
      baseURL: resolved.baseURL,
      temperature: settings.temperature,
      signal,
    };

    let text = '';
    // Preserve first-seen order of tool calls.
    const callOrder: string[] = [];
    const calls = new Map<string, PendingCall>();
    let errored = false;

    for await (const delta of adapter.stream(req)) {
      if (signal.aborted) break;

      switch (delta.type) {
        case 'text': {
          text += delta.text;
          cb.onText(delta.text);
          break;
        }
        case 'tool_call': {
          let pending = calls.get(delta.id);
          if (!pending) {
            pending = { name: delta.name, args: '' };
            calls.set(delta.id, pending);
            callOrder.push(delta.id);
          } else if (delta.name) {
            // Some providers only send the name on the first chunk; keep any
            // non-empty name we receive.
            pending.name = delta.name;
          }
          pending.args += delta.argsDelta;
          break;
        }
        case 'tool_call_done':
          // Arguments fully streamed for this id; nothing extra to do — the
          // accumulated string is parsed after the stream ends.
          break;
        case 'error': {
          errored = true;
          cb.onError(delta.error);
          break;
        }
        case 'done':
          break;
      }

      if (errored) break;
    }

    if (errored) break;
    if (signal.aborted) break;

    // Materialize accumulated tool calls, parsing their argument strings.
    const toolCalls: ToolCall[] = callOrder.map((id) => {
      const pending = calls.get(id)!;
      let parsed: Record<string, unknown> = {};
      const raw = pending.args.trim();
      if (raw) {
        try {
          const value = JSON.parse(raw);
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            parsed = value as Record<string, unknown>;
          }
        } catch {
          // Leave parsed as {} on malformed JSON.
          parsed = {};
        }
      }
      return { id, name: pending.name, arguments: parsed };
    });

    // Build & record the assistant message for this step.
    const assistantMsg: ChatMessage = { role: 'assistant', content: text };
    if (toolCalls.length > 0) assistantMsg.toolCalls = toolCalls;
    working.push(assistantMsg);
    appended.push(assistantMsg);

    for (const call of toolCalls) cb.onToolCall(call);

    // No tool calls → the model has produced its final answer (also covers the
    // guard against an empty, non-acting step that would otherwise spin).
    if (toolCalls.length === 0) break;

    // Execute each requested tool and feed the result back into the transcript.
    for (const call of toolCalls) {
      if (signal.aborted) break;

      const result: ToolResult = await registry.execute(call);
      cb.onToolResult(result);

      const toolMsg: ChatMessage = {
        role: 'tool',
        content: result.content,
        toolCallId: result.toolCallId,
        name: call.name,
      };
      working.push(toolMsg);
      appended.push(toolMsg);
    }

    // Loop continues: stream again with the tool results in context.
  }

  return appended;
}
