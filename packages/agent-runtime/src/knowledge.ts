/**
 * Answers from the tenant's knowledge: an answer a person approved, or what the found passages
 * say, with its sources. The best passage is quoted as it stands. Where the deployment lets a
 * model word answers, it may say it shorter, one sentence at a time and each with its source; a
 * sentence its source does not support is not sent. Only what an answer rests on is cited.
 */
import type { ApprovedAnswer, JsonSchema, JsonValue, RetrievedPassage } from '@ameen/kernel';
import { sentencesOf } from '@ameen/knowledge';
import { basePart, type Intent } from './act.js';
import { Halted, customerInPerson, permit } from './gate.js';
import { unsupportedIn, type Claim } from './grounding/support.js';
import { instructionTextIn } from './guards.js';
import { UNSEEN } from './intake.js';
import { callModel, modelAllowed } from './model.js';
import { isRecord } from './text.js';
import type { Part, TurnContext } from './types.js';

const TOP_K = 3;
/** Below this a passage is not about the question, and nothing is answered from it. */
export const ENOUGH = 0.5;
const MAX_QUOTE = 600;
const MAX_CLAIMS = 6;

/** What this caller may be told of labelled documents: what their verified sign-in says, and only while the customer speaks in person. */
const labelsOf = (ctx: TurnContext): readonly string[] => (customerInPerson(ctx) ? (ctx.request.principal?.accessLabels ?? []) : []);

/** The answer a person approved for this question, when there is one. A knowledge base that does not answer gives none. */
export async function approvedFor(ctx: TurnContext, text: string): Promise<ApprovedAnswer | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || text === '') return undefined;
  const found = await ctx.journal.step('knowledge.approved', async () => {
    try {
      if (await permit(ctx, { kind: 'knowledge' })) return null;
      return ((await knowledge.approvedAnswer(ctx.scope, { text, locale: ctx.locale, accessLabels: labelsOf(ctx) })) ?? null) as unknown as JsonValue;
    } catch (error) {
      if (error instanceof Halted) throw error;
      return null;
    }
  });
  return (found ?? undefined) as unknown as ApprovedAnswer | undefined;
}

const OWN = /(?:^|[^\p{L}])(?:my|mine|our|ours)(?![\p{L}])|(?:^|[^\p{L}])(?:رصيدي|حسابي|حساباتي|طلبي|طلباتي|حجزي|حجوزاتي|موعدي|مواعيدي|بطاقتي|بطاقاتي|فاتورتي|ملفي|بياناتي|لي|لدي|عندي)(?![\p{L}])/iu;
/** Whether somebody asks about what is theirs. Documents say what holds for everybody: only a tool knows what holds for one customer. */
export const asksAboutOwn = (text: string): boolean => OWN.test(text);

const QUESTION = /[?؟]\s*$|^\s*(?:what|when|where|which|who|whose|how|why|is|are|do|does|can|may|must)(?![\p{L}])|^\s*(?:هل|ما|ماذا|متى|كم|أين|اين|كيف|لماذا|من)(?![\p{L}])/iu;
/** Whether something is asked, and not only named or ordered. */
export const isQuestion = (text: string): boolean => QUESTION.test(text);

const TASK = [
  'Task: answer the question with the numbered passages, in one to three short sentences.',
  'Each sentence must repeat what one sentence of a passage says, in its words and in their order, with its figures and its conditions, and name the number of that passage.',
  'If the passages do not answer the question, give no sentence.',
].join('\n');
const CLAIMS = {
  type: 'object', additionalProperties: false, required: ['sentences'],
  properties: { sentences: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'passage'], properties: { text: { type: 'string' }, passage: { type: 'integer' } } } } },
} as unknown as JsonSchema;

function claimsIn(structured: JsonValue | undefined): Claim[] | undefined {
  const list = isRecord(structured) ? structured['sentences'] : undefined;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_CLAIMS) return undefined;
  return list.map((item: unknown): Claim => {
    const { text, passage } = isRecord(item) ? item : {};
    return { text: typeof text === 'string' ? text.replace(UNSEEN, '').trim() : '', sources: Number.isSafeInteger(passage) ? [(passage as number) - 1] : [] };
  });
}

const supports = (passages: readonly RetrievedPassage[]) => passages.map(({ text, citation }) => ({ heading: citation.title ?? '', text }));

/** The answer in a model's words, when every sentence of it stands on the passage it names. */
async function worded(ctx: TurnContext, question: string, passages: readonly RetrievedPassage[]): Promise<Claim[] | undefined> {
  if (ctx.options.wording !== 'model' || ctx.tainted || !modelAllowed(ctx)) return undefined;
  const content = JSON.stringify({ question, passages: passages.map(({ text, citation }, index) => ({ number: index + 1, title: citation.title ?? '', text })) });
  const answer = await callModel(ctx, { task: 'compose', messages: [{ role: 'user', content }], output: { name: 'sentences', schema: CLAIMS } }, TASK);
  const claims = claimsIn(answer?.structured);
  if (!claims) return undefined;
  const wrong = unsupportedIn(claims, supports(passages));
  if (wrong.length === 0) return claims;
  await ctx.audit('runtime.answer.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: `citation:${[...new Set(wrong.map(({ kind }) => kind))].sort().join(',')}` });
  return undefined;
}

/** What the passages this caller may see say about a request that no action was placed for. */
export async function fromKnowledge(ctx: TurnContext, intent: Intent): Promise<Part | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || intent.text === '') return undefined;
  const found = await ctx.journal.step('knowledge.retrieve', async () => {
    try {
      if (await permit(ctx, { kind: 'knowledge' })) return [];
      return (await knowledge.retrieve(ctx.scope, { text: intent.text, locale: ctx.locale, topK: TOP_K, accessLabels: labelsOf(ctx) })) as unknown as JsonValue;
    } catch (error) {
      if (error instanceof Halted) throw error;
      return [];
    }
  });
  const passages = (found as unknown as readonly RetrievedPassage[]).filter((passage) => passage.score >= ENOUGH);
  const [best] = passages;
  if (!best) return undefined;
  if (instructionTextIn({ passages: passages.map(({ text, citation }) => ({ text, title: citation.title ?? '' })) })) {
    ctx.tainted = true;
    await ctx.audit('runtime.guard.result', 'knowledge', { requestId: ctx.turnId, category: 'instruction_text' });
  }
  const quoted = best.text.length > MAX_QUOTE ? sentencesOf(best.text).reduce((sum, sentence) => (sum.length + sentence.length < MAX_QUOTE ? `${sum} ${sentence}`.trim() : sum), '') || best.text.slice(0, MAX_QUOTE) : best.text;
  const claims = (await worded(ctx, intent.text, passages)) ?? [{ text: quoted, sources: [0] }];
  const cited = [...new Set(claims.flatMap(({ sources }) => sources))].map((source) => passages[source] as RetrievedPassage);
  const result = { passages: cited.map(({ text, citation }) => ({ text, source: citation.title ?? citation.sourceId })) };
  ctx.evidence.add(result);
  return basePart(intent, { outcome: 'answered', status: 'answered', text: claims.map(({ text }) => text).join(' '), citations: cited.map(({ citation }) => citation), result, rewordable: false });
}
