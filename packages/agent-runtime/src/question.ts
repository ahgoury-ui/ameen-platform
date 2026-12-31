/**
 * The one question a session has open, and the one place that decides whether what a customer
 * sends answers it. A question can be answered only when the reply that showed it was the reply
 * of a turn that ended the ordinary way and gave its session back the ordinary way, and only by
 * something that was sent after that reply: a press that carries the question's id, the token of
 * the action gateway, or a typed answer that arrived after the reply was ready. Everything else is
 * a new message. Only the customer in person gives a yes (`customerInPerson` in `gate.ts`).
 */
import { canonicalJson, cryptoRegistry, type Heard, type JsonValue, type Locale, type UiAction } from '@ameen/kernel';
import { heardAs } from './heard.js';
import { sayings } from './messages.js';
import type { Dialogue, OpenQuestion, Pending, TurnContext } from './types.js';

/** What the customer sent, as a text and as the press it may have been. */
export interface Said {
  readonly text: string;
  /** It was spoken: what the channel knows of that. */
  readonly heard?: Heard;
  readonly press?: {
    readonly slot?: string; readonly value?: JsonValue; readonly cancel?: boolean; readonly choose?: string; readonly confirm?: boolean;
    /** The token of the action gateway, of a confirmation that names one. */
    readonly token?: string;
    /** The id of the question the pressed card belongs to. */
    readonly question?: string;
  };
}

export type Verdict =
  /** It answers the open question: with a yes or a no, or (`accepted` left out) with a value. */
  | { readonly as: 'answer'; readonly accepted?: boolean }
  /** A yes that was sent before the question was shown: nothing changes, and the question stays. */
  | { readonly as: 'early' }
  /** A press for a question that is not the open one: nothing changes. */
  | { readonly as: 'stale' }
  /** It was spoken, and is not certain enough for what it would be: nothing changes, and it is asked again. */
  | { readonly as: 'unclear' }
  | { readonly as: 'new' };

const LETTERS = 'abcdefghijklmnop';

/** A dialogue with nothing open: no question, nothing it was about, nothing that waited behind it. */
export function closed(dialogue: Dialogue): Dialogue {
  return { expiresAt: dialogue.expiresAt, queue: [], offered: dialogue.offered, signals: dialogue.signals };
}

/** Without the question and what it was about. What waited behind it stays. */
export function answered(dialogue: Dialogue): Dialogue {
  const { question: _answered, filling: _value, pending: _token, proposal: _write, asking: _run, ...rest } = dialogue;
  return rest;
}

/**
 * Opens a question in this turn, in place of whatever was open. The id comes from the kernel's
 * random source and is written in letters only, so that nothing on the way in or out can take it
 * for a number or a secret and change it. `shown` is what the customer is shown: the digest binds
 * the question to it.
 */
export function ask(ctx: TurnContext, kind: OpenQuestion['kind'], action: string, shown: JsonValue, about: Pick<Dialogue, 'filling' | 'pending' | 'proposal' | 'asking'>): OpenQuestion {
  const crypto = ctx.options.crypto ?? cryptoRegistry;
  const id = `q${[...crypto.randomBytes(16)].map((byte) => `${LETTERS[byte >> 4] as string}${LETTERS[byte & 15] as string}`).join('')}`;
  const customerId = ctx.request.customer.id;
  const question: OpenQuestion = { id, kind, turnId: ctx.turnId, shownAt: ctx.now(), action, digest: digestOf(ctx, kind, action, shown), ...(customerId === undefined ? {} : { customerId }) };
  ctx.tokens.push(id);
  ctx.dialogue = { ...answered(ctx.dialogue), ...about, question };
  return question;
}

/** Keeps the words of the question that this turn just opened. */
export function worded(ctx: TurnContext, text: string): string {
  const { question } = ctx.dialogue;
  if (question?.turnId === ctx.turnId) ctx.dialogue = { ...ctx.dialogue, question: { ...question, text } };
  return text;
}

export function digestOf(ctx: TurnContext, kind: OpenQuestion['kind'], action: string, shown: JsonValue): string {
  const crypto = ctx.options.crypto ?? cryptoRegistry;
  return crypto.formatDigest(crypto.hash('sha-256', canonicalJson([kind, action, shown])));
}

/** The two answers of a card that asks for a yes. Each carries the id of its question and nothing else. */
export function answerActions(question: OpenQuestion, locale: Locale): UiAction[] {
  const [yes, no] = /^ar\b/.test(locale) ? ['تأكيد', 'إلغاء'] : ['Confirm', 'Cancel'];
  return [{ id: 'confirm', label: yes, kind: 'confirm', value: { question: question.id } }, { id: 'cancel', label: no, kind: 'cancel', value: { question: question.id } }];
}

/**
 * The dialogue a turn leaves when it ends the ordinary way. A question stays open only together
 * with what it asks about, and it is stamped with this turn: its reply is the one that showed the
 * question, or said that it still waits. Anything open without its question is not kept.
 */
export function sealed(dialogue: Dialogue, turnId: string, now: number): Dialogue {
  const { question, filling, pending, proposal, asking, ...rest } = dialogue;
  const about = question?.kind === 'slot' ? filling && { filling } : question?.kind === 'proposal' ? proposal && { proposal } : question?.kind === 'confirmation' ? pending && { pending } : question?.kind === 'step' ? asking && { asking } : undefined;
  if (!question || !about) return { ...rest, queue: [] };
  return { ...rest, ...about, question: { ...question, turnId, shownAt: now } };
}

/**
 * The dialogue a turn begins with. What the session holds open counts only when its question was
 * shown by the last turn that ended the ordinary way; otherwise nothing is open. `orphan` is a
 * confirmation of the gateway that was dropped so: it is closed there too.
 */
export function openedFor(record: { readonly dialogue: Dialogue; readonly last?: string }, startedAt: number): { readonly dialogue: Dialogue; readonly orphan?: Pending } {
  const { dialogue } = record;
  const { question, filling, pending, proposal, asking } = dialogue;
  const live = question === undefined ? !filling && !pending && !proposal && !asking : question.turnId === record.last;
  if (dialogue.expiresAt >= startedAt && live) return { dialogue };
  return { dialogue: closed(dialogue), ...(pending ? { orphan: pending } : {}) };
}

/** Whether a typed message was sent after the reply that showed the question: it arrived when that turn was the last that had ended, and was not received before the reply was ready. */
function arrivedAfter(ctx: TurnContext, question: OpenQuestion): boolean {
  const received = Date.parse(ctx.request.receivedAt);
  // A time that is missing or cannot be read says nothing: such a message is not taken as an answer. The way in that states the time is trusted with it.
  return ctx.sawLast === question.turnId && Number.isFinite(received) && received >= question.shownAt;
}

/** Whether the open question is for a value, and not for a yes. */
export const asksValue = ({ question, asking }: Dialogue): boolean => question?.kind === 'slot' || (question?.kind === 'step' && asking?.what === 'value');

/** What an incoming message is to the open question. Nothing else decides this. */
export function verdictOn(ctx: TurnContext, said: Said): Verdict {
  const { question, pending, asking } = ctx.dialogue;
  const value = asksValue(ctx.dialogue);
  const token = question?.kind === 'confirmation' ? pending?.token : question?.kind === 'step' ? asking?.token : undefined;
  const { press, text, heard } = said;
  if (heard && !press) return heardAs(heard, text, { ...(question ? { question } : {}), value, arrived: question !== undefined && arrivedAfter(ctx, question) });
  if (press?.token !== undefined) return token === press.token ? { as: 'answer', accepted: press.confirm === true } : { as: 'stale' };
  // A press on a card answers the question whose id it carries, and no other. A press to confirm that carries none answers nothing.
  if (press?.question !== undefined || press?.confirm === true) {
    if (!question || press.question !== question.id) return { as: 'stale' };
    return value ? { as: 'new' } : { as: 'answer', accepted: press.confirm === true };
  }
  if (press?.choose !== undefined || !question) return { as: 'new' };
  if (press?.slot !== undefined) return value ? { as: 'answer' } : { as: 'new' };
  // A value is no assent: whatever it leads to is shown before anything is changed. It is taken whenever it comes.
  if (value) return press?.cancel === true ? { as: 'new' } : { as: 'answer' };
  // A no is taken whenever it comes: nothing can come of it.
  if (press?.cancel === true || sayings.no(text) || sayings.cancel(text)) return { as: 'answer', accepted: false };
  if (!sayings.yes(text)) return { as: 'new' };
  return arrivedAfter(ctx, question) ? { as: 'answer', accepted: true } : { as: 'early' };
}
