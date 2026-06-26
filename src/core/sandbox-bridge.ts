// Web-Pi sandbox bridge — runs in the background service worker.
//
// Owns the lifecycle of the offscreen document (which hosts the sandboxed
// iframe) and the request/response bookkeeping for running agent-generated
// tools. The actual untrusted code executes in the sandbox; the background's
// only job here is to:
//   1. ensure the offscreen document exists,
//   2. dispatch a 'run' request and await its 'result',
//   3. service the primitive calls the sandbox makes mid-execution by invoking
//      the trusted `runPrimitive` fn (the ONLY capability generated code gets).
//
// Routing: chrome.runtime.sendMessage from the background fans out to the
// offscreen document AND the side panel (but not back to the background). Every
// message therefore carries a `target` field; contexts ignore anything not
// addressed to them. We only act on { target:'background', ... }.
//
// Protocol over chrome.runtime:
//   background → offscreen:  { target:'offscreen', kind:'run', execId, code, args }
//                            { target:'offscreen', kind:'primitive_result', callId, ok, result|error }
//   offscreen → background:  { target:'background', kind:'primitive', execId, callId, primitive, args }
//                            { target:'background', kind:'result', execId, ok, result|error }

import type { GeneratedTool } from '@/src/core/types';

type RunPrimitiveFn = (
  primitive: string,
  args: Record<string, unknown>,
) => Promise<unknown>;

interface PendingExec {
  runPrimitive: RunPrimitiveFn;
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

// In-flight generated-tool executions, keyed by execId.
const pendingExecs = new Map<string, PendingExec>();

// Hard cap so a runaway / hung tool cannot pin a turn forever.
const EXEC_TIMEOUT_MS = 30_000;

// ─────────────────────────────────────────────────────────────────────────────
// Offscreen document lifecycle
// ─────────────────────────────────────────────────────────────────────────────

// Guard against concurrent creation: the first caller's promise is shared.
let offscreenPromise: Promise<void> | null = null;

export async function ensureOffscreen(): Promise<void> {
  if (offscreenPromise) return offscreenPromise;

  offscreenPromise = (async () => {
    const exists = (await chrome.offscreen.hasDocument?.()) ?? false;
    if (exists) return;
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['IFRAME_SCRIPTING'] as chrome.offscreen.Reason[],
        justification: 'Run user-generated agent tools in a sandbox',
      });
    } catch (err) {
      // A racing creation (e.g. another caller) may have already created it.
      // Only swallow the error if a document genuinely exists now.
      const nowExists = (await chrome.offscreen.hasDocument?.()) ?? false;
      if (!nowExists) throw err;
    }
  })();

  try {
    await offscreenPromise;
  } catch (err) {
    // Reset so a subsequent call can retry creation from scratch.
    offscreenPromise = null;
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Background message listener (registered once at module load)
// ─────────────────────────────────────────────────────────────────────────────

/** Fire-and-forget send to the offscreen relay. */
function postToOffscreen(message: Record<string, unknown>): void {
  chrome.runtime.sendMessage({ target: 'offscreen', ...message }).catch(() => {
    // Offscreen may have been torn down; pending execs will time out.
  });
}

function cleanup(execId: string): void {
  const exec = pendingExecs.get(execId);
  if (exec) clearTimeout(exec.timer);
  pendingExecs.delete(execId);
}

async function handlePrimitive(msg: {
  execId: string;
  callId: string;
  primitive: string;
  args?: Record<string, unknown>;
}): Promise<void> {
  const exec = pendingExecs.get(msg.execId);
  if (!exec) return; // Exec already settled / timed out — drop late calls.
  try {
    const result = await exec.runPrimitive(msg.primitive, msg.args ?? {});
    postToOffscreen({ kind: 'primitive_result', callId: msg.callId, ok: true, result });
  } catch (err) {
    postToOffscreen({
      kind: 'primitive_result',
      callId: msg.callId,
      ok: false,
      error: String((err && (err as Error).message) || err),
    });
  }
}

function handleResult(msg: {
  execId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}): void {
  const exec = pendingExecs.get(msg.execId);
  if (!exec) return;
  cleanup(msg.execId);
  if (msg.ok) exec.resolve(msg.result);
  else exec.reject(new Error(String(msg.error ?? 'generated tool failed')));
}

chrome.runtime.onMessage.addListener((message) => {
  const msg = message as Record<string, unknown> | null;
  if (!msg || typeof msg !== 'object' || msg.target !== 'background') return;

  if (msg.kind === 'primitive') {
    void handlePrimitive(
      msg as unknown as {
        execId: string;
        callId: string;
        primitive: string;
        args?: Record<string, unknown>;
      },
    );
  } else if (msg.kind === 'result') {
    handleResult(
      msg as unknown as { execId: string; ok: boolean; result?: unknown; error?: string },
    );
  }
  // No synchronous response: results are delivered via chrome.runtime.sendMessage.
});

// ─────────────────────────────────────────────────────────────────────────────
// Public entry point
// ─────────────────────────────────────────────────────────────────────────────

export async function runGeneratedTool(
  tool: GeneratedTool,
  args: Record<string, unknown>,
  runPrimitive: RunPrimitiveFn,
): Promise<unknown> {
  await ensureOffscreen();
  const execId = crypto.randomUUID();

  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pendingExecs.has(execId)) return;
      cleanup(execId);
      reject(
        new Error(`Generated tool "${tool.name}" timed out after ${EXEC_TIMEOUT_MS}ms`),
      );
    }, EXEC_TIMEOUT_MS);

    pendingExecs.set(execId, { runPrimitive, resolve, reject, timer });
    postToOffscreen({ kind: 'run', execId, code: tool.code, args });
  });
}
