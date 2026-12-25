/**
 * Answers from the tenant's knowledge: an answer a person approved, or passages that are quoted
 * with their sources. A citation of an answer is always one of a passage that was retrieved in
 * this turn; nothing else can be cited.
 */
import type { ApprovedAnswer, JsonValue } from '@ameen/kernel';
import { basePart, type Intent } from './act.js';
import { Halted, permit } from './gate.js';
import { instructionTextIn } from './guards.js';
import type { Part, TurnContext } from './types.js';

const TOP_K = 3;
/** Below this a passage is not about the question. */
const MIN_SCORE = 0.5;
const MAX_QUOTE = 600;

/** The answer a person approved for this question, when there is one. A knowledge base that does not answer gives none. */
export async function approvedFor(ctx: TurnContext, text: string): Promise<ApprovedAnswer | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || text === '') return undefined;
  const found = await ctx.journal.step('knowledge.approved', async () => {
    try {
      if (await permit(ctx, { kind: 'knowledge' })) return null;
      return ((await knowledge.approvedAnswer(ctx.scope, { text, locale: ctx.locale })) ?? null) as unknown as JsonValue;
    } catch (error) {
      if (error instanceof Halted) throw error;
      return null;
    }
  });
  return (found ?? undefined) as unknown as ApprovedAnswer | undefined;
}

/** Public passages about a request that nothing else placed: the best is quoted as it stands, all are cited. */
export async function fromKnowledge(ctx: TurnContext, intent: Intent): Promise<Part | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || intent.text === '') return undefined;
  const found = await ctx.journal.step('knowledge.retrieve', async () => {
    try {
      if (await permit(ctx, { kind: 'knowledge' })) return [];
      return (await knowledge.retrieve(ctx.scope, { text: intent.text, locale: ctx.locale, topK: TOP_K, accessLabels: [] })) as unknown as JsonValue;
    } catch (error) {
      if (error instanceof Halted) throw error;
      return [];
    }
  });
  const passages = (found as unknown as Awaited<ReturnType<typeof knowledge.retrieve>>).filter((passage) => passage.score >= MIN_SCORE);
  const [best] = passages;
  if (!best) return undefined;
  const result = { passages: passages.map(({ text, citation }) => ({ text, source: citation.title ?? citation.sourceId })) };
  ctx.evidence.add(result);
  if (instructionTextIn(result)) {
    ctx.tainted = true;
    await ctx.audit('runtime.guard.result', 'knowledge', { requestId: ctx.turnId, category: 'instruction_text' });
  }
  return basePart(intent, { outcome: 'answered', status: 'answered', text: best.text.slice(0, MAX_QUOTE), citations: passages.map(({ citation }) => citation), result, rewordable: false });
}
