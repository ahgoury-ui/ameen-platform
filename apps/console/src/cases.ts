/** A request that waits for a person, as the page of whoever answers it holds it: the answer that is being written, and what the server says of it. */
import type { Json, Row } from './definition.js';

/** As much as a message holds. The server refuses more. */
export const MOST_CHARS = 2000;
export const MASKED = '[masked]';

export const isRow = (value: Json | undefined): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
export const rowsOf = (value: Json | undefined): readonly Row[] => (Array.isArray(value) ? value.filter((one) => isRow(one)) : []) as readonly Row[];
export const textsOf = (value: Json | undefined): readonly string[] => (Array.isArray(value) ? value.filter((one) => typeof one === 'string') : []) as readonly string[];

export interface Held {
  readonly why: string;
  readonly kinds: readonly string[];
}
export interface Draft {
  readonly text: string;
  /** The suggestion it was made from. */
  readonly from?: string;
  /** The key a text was first sent with: the same text goes with it again, so that it arrives once. */
  readonly sent?: { readonly text: string; readonly key: string };
  readonly held?: Held;
}
export const EMPTY: Draft = Object.freeze({ text: '' });

/** What was held is about the words as they were, and a suggestion that was taken out is none. */
export function typed({ held: _held, from, ...draft }: Draft, text: string): Draft {
  return { ...draft, text, ...(from === undefined || text.trim() === '' ? {} : { from }) };
}

/** Puts a suggestion into the field, below what stands there. */
export const suggested = (draft: Draft, { id, text }: { readonly id: string; readonly text: string }): Draft => ({ ...typed(draft, draft.text.trim() === '' ? text : `${draft.text.trimEnd()}\n\n${text}`), from: id });

/** Only what was offered last can be named when it is sent. */
export function offered({ from, ...draft }: Draft, ids: readonly string[]): Draft {
  return from === undefined || !ids.includes(from) ? draft : { ...draft, from };
}

/** What is sent, and the draft that remembers with which key. */
export function sending(draft: Draft, newKey: () => string, belongs: boolean): { readonly draft: Draft; readonly input: Row } {
  const text = draft.text.trim();
  const key = draft.sent?.text === text ? draft.sent.key : newKey();
  return { draft: { ...draft, sent: { text, key } }, input: { text, key, belongs, ...(draft.from === undefined ? {} : { suggestion: draft.from }) } };
}

/** What becomes of the draft: a message that went leaves nothing but what was written since. */
export function answered(now: Draft, answer: Json): Draft {
  if (isRow(answer) && answer['sent'] === true) return now.text.trim() === now.sent?.text ? EMPTY : { text: now.text };
  const { why, kinds } = isRow(answer) ? answer : ({} as Row);
  return now.text.trim() === now.sent?.text ? { ...now, held: { why: String(why), kinds: textsOf(kinds) } } : now;
}

/** Whether what was read is to be shown in place of what is there. An answer that comes late is not. */
export const isNewer = (now: Row | undefined, next: Row): boolean => next['unchanged'] !== true && (now === undefined || Number(next['sequence']) >= Number(now['sequence']));

/** How many messages of the customer are there. */
export const wrote = (one: Row | undefined): number => rowsOf(one?.['lines']).filter(({ from }) => from === 'customer').length;

const EVERY_MS = 4000;
const HIDDEN_MS = 20_000;
/** When to ask again: soon while somebody looks, later when nobody does, and less and less often while the server does not answer. */
export const againIn = (hidden: boolean, failures: number): number => Math.min(60_000, (hidden ? HIDDEN_MS : EVERY_MS) * 2 ** Math.min(failures, 4));

export const idsOf = (answer: Json): readonly string[] => rowsOf(isRow(answer) ? answer['items'] : undefined).map(({ id }) => String(id));
/** Whether something is there that was not. What went away is no news. */
export const hasNew = (known: readonly string[], now: readonly string[]): boolean => now.some((id) => !known.includes(id));
