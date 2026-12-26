/**
 * Answers from the tenant's knowledge: an answer a person approved, or what the found passages
 * say, with its sources. The best passage is quoted as it stands. Where the deployment lets a
 * model word answers, it may choose among the sentences of the passages; what is sent is always
 * the documents' own text. Only what an answer rests on is cited.
 */
import type { ApprovedAnswer, JsonSchema, JsonValue, RetrievalQuery, RetrievedPassage } from '@ameen/kernel';
import { basePart, type Intent } from './act.js';
import { Halted, customerInPerson, permit } from './gate.js';
import { headed, quotationsOf, unsupportedIn, type Claim, type Support } from './grounding/support.js';
import { instructionTextIn } from './guards.js';
import { UNSEEN } from './intake.js';
import { callModel, modelAllowed } from './model.js';
import { isRecord } from './text.js';
import type { Part, TurnContext } from './types.js';

const TOP_K = 3;
/** Below this a passage is not about the question, and nothing is answered from it. */
export const ENOUGH = 0.5;
const MAX_CLAIMS = 6;

/** What this caller may be told of labelled documents: what their verified sign-in says, and only while the customer speaks in person. */
const labelsOf = (ctx: TurnContext): readonly string[] => (customerInPerson(ctx) ? (ctx.request.principal?.accessLabels ?? []) : []);

/** Whether this question may go to a model to be compared by its meaning, and what in it is known to be personal. A look into the documents needs no model; where none may be called, their words decide. */
async function meaningOf(ctx: TurnContext): Promise<Pick<RetrievalQuery, 'wordsOnly' | 'personalValues'>> {
  return { ...((await permit(ctx, { kind: 'model' })) ? { wordsOnly: true } : {}), personalValues: ctx.customerName === undefined ? [] : [ctx.customerName] };
}

/**
 * A look into the knowledge as a step of the turn's record. A turn that is taken up again looks
 * again, whatever is on record: what was found then may have been withdrawn, replaced or run out.
 */
async function looking<T>(ctx: TurnContext, kind: string, none: T, look: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    try {
      return (await permit(ctx, { kind: 'knowledge' })) ? none : await look();
    } catch (error) {
      if (error instanceof Halted) throw error;
      return none;
    }
  };
  const found = await ctx.journal.step(kind, async () => (await run()) as unknown as JsonValue);
  return ctx.journal.resumed > 0 ? run() : (found as unknown as T);
}

/** The answer a person approved for this question, when there is one. A knowledge base that does not answer gives none. */
export async function approvedFor(ctx: TurnContext, text: string): Promise<ApprovedAnswer | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || text === '') return undefined;
  return (await looking<ApprovedAnswer | null>(ctx, 'knowledge.approved', null, async () => (await knowledge.approvedAnswer(ctx.scope, { text, locale: ctx.locale, accessLabels: labelsOf(ctx) })) ?? null)) ?? undefined;
}

const OWN = /(?:^|[^\p{L}])(?:my|mine|our|ours)(?![\p{L}])|(?:^|[^\p{L}])(?:رصيدي|حسابي|حساباتي|طلبي|طلباتي|حجزي|حجوزاتي|موعدي|مواعيدي|بطاقتي|بطاقاتي|فاتورتي|ملفي|بياناتي|لي|لدي|عندي)(?![\p{L}])/iu;
/** Whether somebody asks about what is theirs. Documents say what holds for everybody: only a tool knows what holds for one customer. */
export const asksAboutOwn = (text: string): boolean => OWN.test(text);

const QUESTION = /[?؟]\s*$|^\s*(?:what|when|where|which|who|whose|how|why|is|are|do|does|can|may|must)(?![\p{L}])|^\s*(?:هل|ما|ماذا|متى|كم|أين|اين|كيف|لماذا|من)(?![\p{L}])/iu;
/** Whether something is asked, and not only named or ordered. */
export const isQuestion = (text: string): boolean => QUESTION.test(text);

const TASK = [
  'Task: choose the one to three sentences of the numbered passages that answer the question.',
  'Copy each sentence whole and unchanged, and name the number of its passage. A sentence that is shortened, joined or worded otherwise is refused.',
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

const supportOf = ({ text, heading = '', citation }: RetrievedPassage): Support => ({ title: citation.title ?? '', heading, text });

/** The sentences a model chose, when every one of them is a sentence of the passage it names. */
async function chosen(ctx: TurnContext, question: string, passages: readonly RetrievedPassage[]): Promise<readonly Claim[] | undefined> {
  if (ctx.options.wording !== 'model' || ctx.tainted || !modelAllowed(ctx)) return undefined;
  const content = JSON.stringify({ question, passages: passages.map((passage, index) => ({ number: index + 1, ...supportOf(passage) })) });
  const answer = await callModel(ctx, { task: 'compose', messages: [{ role: 'user', content }], output: { name: 'sentences', schema: CLAIMS } }, TASK);
  const claims = claimsIn(answer?.structured);
  if (!claims) return undefined;
  const supports = passages.map(supportOf);
  const wrong = unsupportedIn(claims, supports);
  if (wrong.length === 0) return quotationsOf(claims, supports);
  await ctx.audit('runtime.answer.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: `citation:${[...new Set(wrong.map(({ kind }) => kind))].sort().join(',')}` });
  return undefined;
}

/** What the passages this caller may see say about a request that no action was placed for. */
export async function fromKnowledge(ctx: TurnContext, intent: Intent): Promise<Part | undefined> {
  const { knowledge } = ctx.options;
  if (!knowledge || intent.text === '') return undefined;
  const found = await looking<readonly RetrievedPassage[]>(ctx, 'knowledge.retrieve', [], async () => knowledge.retrieve(ctx.scope, { text: intent.text, locale: ctx.locale, topK: TOP_K, accessLabels: labelsOf(ctx), ...(await meaningOf(ctx)) }));
  const passages = found.filter((passage) => passage.score >= ENOUGH);
  const [best] = passages;
  if (!best) return undefined;
  if (instructionTextIn({ passages: passages.map(supportOf) as unknown as JsonValue })) {
    ctx.tainted = true;
    await ctx.audit('runtime.guard.result', 'knowledge', { requestId: ctx.turnId, category: 'instruction_text' });
  }
  const claims = (await chosen(ctx, intent.text, passages)) ?? [{ text: headed(supportOf(best), best.text), sources: [0] }];
  const cited = [...new Set(claims.flatMap(({ sources }) => sources))].map((source) => passages[source] as RetrievedPassage);
  const result = { passages: cited.map(({ text, heading = '', citation }) => ({ text, heading, source: citation.title ?? citation.sourceId })) };
  ctx.evidence.add(result);
  return basePart(intent, { outcome: 'answered', status: 'answered', text: claims.map(({ text }) => text).join(' '), citations: cited.map(({ citation }) => citation), result, rewordable: false });
}
