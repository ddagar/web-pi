// Web-Pi sandbox runtime.
// Runs inside the sandboxed iframe hosted by the offscreen document. This page
// is CSP-exempt (see wxt.config.ts: script-src includes 'unsafe-eval'), so it is
// the ONLY place untrusted, agent-generated tool code is evaluated.
//
// Message protocol (window.postMessage with the offscreen parent):
//   parent (offscreen) → sandbox:
//     { kind:'run', execId, code, args }                          start an execution
//     { kind:'primitive_result', callId, ok, result?, error? }    answer a host call
//   sandbox → parent (offscreen):
//     { kind:'primitive', execId, callId, primitive, args }       request a host call
//     { kind:'result', execId, ok, result?, error? }              execution finished
//
// Generated code never touches chrome.* — it may only reach the allowlisted
// primitives via `host.<primitive>(args)`, which round-trips to the background.

import { PRIMITIVES } from '@/src/core/constants';

// Inbound message shapes from the offscreen parent.
interface RunMsg {
  kind: 'run';
  execId: string;
  code: string;
  args: unknown;
}
interface PrimitiveResultMsg {
  kind: 'primitive_result';
  callId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

// Pending host.<primitive>() calls, keyed by callId, awaiting a primitive_result.
interface PendingCall {
  resolve(value: unknown): void;
  reject(reason: unknown): void;
}
const pendingPrimitives = new Map<string, PendingCall>();

type HostApi = Record<string, (args?: Record<string, unknown>) => Promise<unknown>>;

// `new AsyncFunction('args','host', code)` builds an async function we can call
// as fn(args, host). Reaching the constructor via the prototype avoids needing
// the global symbol (which isn't exposed directly).
const AsyncFunction = Object.getPrototypeOf(async function () {
  /* noop */
}).constructor as new (...names: string[]) => (args: unknown, host: HostApi) => Promise<unknown>;

/** Send a primitive request to the parent and resolve when its result returns. */
function callPrimitive(
  execId: string,
  primitive: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const callId = crypto.randomUUID();
    pendingPrimitives.set(callId, { resolve, reject });
    window.parent.postMessage({ kind: 'primitive', execId, callId, primitive, args }, '*');
  });
}

/** Build the `host` object exposing exactly the allowlisted primitives. */
function makeHost(execId: string): HostApi {
  const host: HostApi = {};
  for (const name of PRIMITIVES) {
    host[name] = (args: Record<string, unknown> = {}) => callPrimitive(execId, name, args ?? {});
  }
  return host;
}

/** Execute one generated tool body and report the outcome to the parent. */
async function runExec(execId: string, code: string, args: unknown): Promise<void> {
  try {
    const host = makeHost(execId);
    const fn = new AsyncFunction('args', 'host', code);
    const result = await fn(args, host);
    // The post itself can throw if `result` isn't structured-cloneable; that
    // lands in the catch below and is reported as an error result.
    window.parent.postMessage({ kind: 'result', execId, ok: true, result }, '*');
  } catch (err) {
    window.parent.postMessage(
      {
        kind: 'result',
        execId,
        ok: false,
        error: String((err && (err as Error).message) || err),
      },
      '*',
    );
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as (Partial<RunMsg> & Partial<PrimitiveResultMsg>) | null;
  if (!msg || typeof msg !== 'object') return;

  if (msg.kind === 'run') {
    if (typeof msg.execId !== 'string' || typeof msg.code !== 'string') return;
    void runExec(msg.execId, msg.code, msg.args);
    return;
  }

  if (msg.kind === 'primitive_result') {
    if (typeof msg.callId !== 'string') return;
    const pending = pendingPrimitives.get(msg.callId);
    if (!pending) return;
    pendingPrimitives.delete(msg.callId);
    if (msg.ok) pending.resolve(msg.result);
    else pending.reject(new Error(String(msg.error ?? 'primitive failed')));
  }
});
