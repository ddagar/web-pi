// Message compaction: keep long transcripts under the model's context window by
// rolling older turns into a dense running summary while preserving the most
// recent messages verbatim.
//
// The session carries a `compaction` record ({ summary, coveredCount }) tracking
// how many leading messages have already been folded into the summary. Each time
// the transcript grows past the trigger ratio we summarize the newly-uncovered
// "head" slice (everything except the last `keepRecent`), append it to the prior
// summary, and feed the model `[summary, ...recent]` instead of the full path.

import type { ChatMessage, ChatRequest, Session, Settings, StreamDelta } from '@/src/core/types';
import { DEFAULT_COMPACTION, COMPACTION_TRIGGER_RATIO } from '@/src/core/constants';
import { pathMessages } from '@/src/core/session';
import { resolveProvider } from '@/src/core/providers';

/**
 * Rough token estimate for a transcript: ~4 chars per token, counting both the
 * message content and any serialized tool-call arguments.
 */
export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += m.content.length;
    if (m.toolCalls && m.toolCalls.length > 0) {
      chars += JSON.stringify(m.toolCalls).length;
    }
  }
  return Math.round(chars / 4);
}

/** Serialize a single message into a compact, model-readable line. */
function serializeMessage(m: ChatMessage): string {
  const parts: string[] = [`${m.role.toUpperCase()}: ${m.content}`];
  if (m.toolCalls && m.toolCalls.length > 0) {
    for (const c of m.toolCalls) {
      parts.push(`  [tool_call ${c.name}(${JSON.stringify(c.arguments)})]`);
    }
  }
  return parts.join('\n');
}

const SUMMARY_SYSTEM =
  'You compress conversation history. Output a dense bullet summary preserving ' +
  'facts, decisions, tool results, and open threads.';

/**
 * Run a single one-shot LLM call to summarize the head slice (prefixed with any
 * prior rolling summary). Returns the concatenated streamed text, or '' on
 * error/empty so callers can fall back to the uncompacted transcript.
 */
async function summarizeHead(
  head: ChatMessage[],
  priorSummary: string,
  settings: Settings,
): Promise<string> {
  try {
    const { adapter, model, apiKey, baseURL } = resolveProvider(settings);

    const sections: string[] = [];
    if (priorSummary.trim()) {
      sections.push(`Prior summary so far:\n${priorSummary}`);
    }
    sections.push(
      `New conversation messages to fold into the summary:\n${head
        .map(serializeMessage)
        .join('\n')}`,
    );
    sections.push(
      'Produce one consolidated dense bullet summary covering the prior summary ' +
        'and the new messages together.',
    );

    const req: ChatRequest = {
      model,
      apiKey,
      system: SUMMARY_SYSTEM,
      messages: [{ role: 'user', content: sections.join('\n\n') }],
      ...(baseURL ? { baseURL } : {}),
    };

    let text = '';
    for await (const delta of adapter.stream(req) as AsyncIterable<StreamDelta>) {
      if (delta.type === 'text') {
        text += delta.text;
      } else if (delta.type === 'error') {
        return '';
      } else if (delta.type === 'done') {
        break;
      }
    }
    return text.trim();
  } catch {
    return '';
  }
}

/**
 * Prepare the messages for a turn, compacting older history when the transcript
 * grows past the trigger ratio. Never throws and never mutates the input
 * session — returns a (possibly new) session plus the messages to send.
 */
export async function prepareTurnMessages(
  session: Session,
  settings: Settings,
): Promise<{ messages: ChatMessage[]; session: Session; compactedCount: number }> {
  const cfg = settings.compaction ?? DEFAULT_COMPACTION;
  const full = pathMessages(session);

  // Below threshold (or disabled): send everything as-is.
  if (!cfg.enabled || estimateTokens(full) <= COMPACTION_TRIGGER_RATIO * cfg.contextTokens) {
    return { messages: full, session, compactedCount: 0 };
  }

  const prevCovered = session.compaction?.coveredCount ?? 0;
  const priorSummary = session.compaction?.summary ?? '';
  const cutoff = full.length - cfg.keepRecent;

  // The newly-uncovered slice we need to fold into the summary.
  const head = full.slice(prevCovered, cutoff);
  const recent = full.slice(cutoff);

  // Nothing new to compact (e.g. keepRecent covers everything): send as-is.
  if (head.length === 0) {
    return { messages: full, session, compactedCount: 0 };
  }

  const newSummary = await summarizeHead(head, priorSummary, settings);

  // Defensive fallback: a failed/empty summary means we keep the full transcript.
  if (!newSummary) {
    return { messages: full, session, compactedCount: 0 };
  }

  const nextSession: Session = {
    ...session,
    compaction: { summary: newSummary, coveredCount: cutoff },
  };

  const messages: ChatMessage[] = [
    { role: 'user', content: '[Earlier conversation summary]\n' + newSummary },
    ...recent,
  ];

  return { messages, session: nextSession, compactedCount: cutoff - prevCovered };
}
