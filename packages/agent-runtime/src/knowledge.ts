/**
 * Answers from the tenant's knowledge: an answer a person approved, or what the found passages
 * say, with its source. One passage is quoted whole, as what its document says. Where the
 * deployment lets a model word answers, it may choose which of the passages that is, and nothing
 * more. Only what is quoted is cited.
 */
import type { ApprovedAnswer, JsonSchema, JsonValue, RetrievalQuery, RetrievedPassage } from '@ameen/kernel';
import { basePart, type Intent } from './act.js';
import { Halted, customerInPerson, permit } from './gate.js';
import { forDocuments } from './asking.js';
import { quoteOf, type Quoted } from './grounding/quote.js';
import { instructionTextIn, withoutCardNumbers } from './guards.js';
import { callModel, modelAllowed } from './model.js';
import { isRecord } from './text.js';
import type { Part, TurnContext } from './types.js';
import { PASSAGE_TASK } from './instructions.js';

const TOP_K = 3;
/** Below this a passage is not about the question, and nothing is answered from it. */
export const ENOUGH = 0.5;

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

const CHOICE = { type: 'object', additionalProperties: false, required: ['passage'], properties: { passage: { type: 'integer' } } } as unknown as JsonSchema;

const quotedOf = ({ text, heading = '', more, citation }: RetrievedPassage): Quoted => ({ title: citation.title ?? citation.sourceId, heading, text, more: more === true });

/** The passage a model chose among several. Nothing else it says is read, and a number that is none of theirs chooses nothing. */
async function chosen(ctx: TurnContext, question: string, passages: readonly RetrievedPassage[]): Promise<RetrievedPassage | undefined> {
  if (passages.length < 2 || ctx.options.wording !== 'model' || ctx.tainted || !modelAllowed(ctx)) return undefined;
  const content = JSON.stringify({ question, passages: passages.map((passage, index) => ({ number: index + 1, ...quotedOf(passage) })) });
  const answer = await callModel(ctx, { task: 'compose', messages: [{ role: 'user', content }], output: { name: 'passage', schema: CHOICE } }, PASSAGE_TASK);
  const number = isRecord(answer?.structured) ? answer.structured['passage'] : undefined;
  if (number === undefined || number === 0) return undefined;
  const passage = typeof number === 'number' ? passages[number - 1] : undefined;
  if (!passage) await ctx.audit('runtime.answer.rejected', `turn:${ctx.turnId}`, { requestId: ctx.turnId, reason: 'citation:unknown_source' });
  return passage;
}

/**
 * The passages with every whole card number taken out of their texts, their headings, the titles of their documents and what is shown of them as a source,
 * and how many that were. Done where the passages are found, before the turn records them: a number that staff put
 * into a document is neither kept with the turn, nor quoted, nor given to a model.
 */
export function withoutCards(passages: readonly RetrievedPassage[]): { readonly passages: readonly RetrievedPassage[]; readonly cards: number } {
  let cards = 0;
  const cleaned = (text: string): string => {
    const found = withoutCardNumbers(text);
    cards += found.removed;
    return found.text;
  };
  const clean = ({ heading, citation, ...passage }: RetrievedPassage): RetrievedPassage => ({
    ...passage,
    text: cleaned(passage.text),
    ...(heading === undefined ? {} : { heading: cleaned(heading) }),
    citation: { ...citation, ...(citation.title === undefined ? {} : { title: cleaned(citation.title) }), ...(citation.snippet === undefined ? {} : { snippet: cleaned(citation.snippet) }) },
  });
  return { passages: passages.map(clean), cards };
}

/** What a look into the documents came to: an answer, that they hold nothing on it, or that they were not the place to look. */
export type Looked = Part | 'nothing' | 'not_asked';

/** What the passages this caller may see say about a question that no action was placed for. Nothing but a question to everybody's rules gets here, whatever way it came. */
export async function fromKnowledge(ctx: TurnContext, intent: Intent): Promise<Looked> {
  const { knowledge } = ctx.options;
  if (!knowledge || intent.text === '' || !forDocuments(intent.text)) return 'not_asked';
  let cards = 0;
  const found = await looking<readonly RetrievedPassage[]>(ctx, 'knowledge.retrieve', [], async () => {
    const cleaned = withoutCards(await knowledge.retrieve(ctx.scope, { text: intent.text, locale: ctx.locale, topK: TOP_K, accessLabels: labelsOf(ctx), ...(await meaningOf(ctx)) }));
    cards = cleaned.cards;
    return cleaned.passages;
  });
  const passages = found.filter((passage) => passage.score >= ENOUGH);
  // A document, or a picture that was read, held a whole card number. Staff put it into use; it is quoted to nobody and given to no model all the same.
  if (cards > 0) await ctx.audit('runtime.guard.result', 'knowledge', { requestId: ctx.turnId, category: 'card_number' });
  const [best] = passages;
  if (!best) return found.length > 0 || (await looking(ctx, 'knowledge.covers', false, async () => knowledge.covers(ctx.scope, labelsOf(ctx)))) ? 'nothing' : 'not_asked';
  if (instructionTextIn({ passages: passages.map(quotedOf) as unknown as JsonValue })) {
    ctx.tainted = true;
    await ctx.audit('runtime.guard.result', 'knowledge', { requestId: ctx.turnId, category: 'instruction_text' });
  }
  const passage = (await chosen(ctx, intent.text, passages)) ?? best;
  const quoted = quotedOf(passage);
  const result = { passages: [{ text: quoted.text, heading: quoted.heading ?? '', source: quoted.title }] };
  ctx.evidence.add(result);
  return basePart(intent, { outcome: 'answered', status: 'answered', text: quoteOf(quoted, ctx.locale), citations: [passage.citation], result, rewordable: false });
}
