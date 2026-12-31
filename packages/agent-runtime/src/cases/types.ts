/**
 * A case: a request of a customer that a person answers. It is a stream of events in the tenant's
 * store, and everything about it is made from them. It holds no token and no id of a session.
 * Decision 0123.
 */
import type { AuthLevel, ChannelRef, JsonObject, Locale, LocalizedText } from '@ameen/kernel';

/** `policy`: policy or a limit sent it to a person; `workflow`: a run came to its step for one; `asked`: the customer asked for one. */
export type CaseWhy = 'policy' | 'workflow' | 'asked';
export type CasePhase = 'waiting' | 'taken' | 'closed';
/** `too_long`: a case ends after 30 days, whoever has it. */
export type CaseEnd = 'solved' | 'to_assistant' | 'left' | 'nobody' | 'silent' | 'too_long';

export interface CaseReason {
  readonly why: CaseWhy;
  readonly at: string;
  /** The queue that was asked for, when it is not the one the case is in. */
  readonly asked?: string;
  readonly turn?: string;
  readonly run?: string;
  readonly action?: string;
  readonly receipt?: string;
}

/** What the gateway did in a turn, as the turn recorded it. */
export interface Deed {
  readonly action: string;
  readonly outcome: 'done' | 'refused' | 'failed' | 'unknown' | 'passed_on' | 'asked';
  readonly reason?: string;
  readonly receipts: readonly string[];
  readonly at: string;
}

export type LineFrom = 'customer' | 'assistant' | 'staff';

export interface Line {
  /** Names the line, so that it is added once: by the turn, or by the key the page of the person gave it. */
  readonly key: string;
  readonly from: LineFrom;
  readonly text: string;
  readonly at: string;
  /** For the customer's words: how they were signed in. For a person's: the level somebody needs to be shown them. */
  readonly level: AuthLevel;
  /** What the way in found in it. */
  readonly marks?: readonly string[];
  readonly deeds?: readonly Deed[];
  /** Who of the staff wrote it. Nothing the customer is given names them. */
  readonly by?: string;
  readonly record?: number;
}

export interface Note {
  readonly text: string;
  readonly at: string;
  readonly by: string;
}

/** A text that was offered to the person as an answer: its name, and how the text is known again. */
export interface Suggested {
  readonly id: string;
  readonly digest: string;
}

/** How long a case waits for what. Fixed when it is opened, so that a change of the settings moves no case that is open. */
export interface CaseTimes {
  readonly waitMs: number;
  readonly answerMs: number;
}

/** What a case is opened with. */
export interface Opening {
  readonly id: string;
  /** The pointer to the one open case of this person or conversation. */
  readonly key: string;
  readonly queue: string;
  readonly title: LocalizedText;
  readonly reason: CaseReason;
  readonly customerId?: string;
  /** Everyone the customer counts as: none of them takes the case. */
  readonly persons: readonly string[];
  /** The name of the session, never its id. Not there for a run that ended with nobody in a conversation. */
  readonly session?: string;
  readonly channel?: ChannelRef;
  readonly level: AuthLevel;
  /** How the conversation it is opened from was signed in, when something before that was said at a higher level. */
  readonly here?: AuthLevel;
  readonly locale: Locale;
  readonly times: CaseTimes;
  readonly lines: readonly Line[];
  /** Something was said before that is not in `lines`. */
  readonly missing?: true;
  readonly record: number;
  /** From the `ErasurePort`, when the turn or the step began. */
  readonly stamp?: string;
}

/** Something that was given to the customer while a message before it waited for them to sign in as they did. Who names it has it, and not that message nor what a person wrote after that in its case. */
export interface Past {
  readonly sequence: number;
  /** The ids of the messages that waited, the first of each case. They may be of earlier cases of theirs. */
  readonly behind: readonly string[];
}

export type CaseEvent =
  | { readonly type: 'opened'; readonly data: Opening & { readonly at: string } }
  | { readonly type: 'reason'; readonly data: CaseReason }
  | { readonly type: 'line'; readonly data: Line }
  | { readonly type: 'taken'; readonly data: { readonly at: string; readonly by: string; readonly persons: readonly string[]; readonly record: number } }
  | { readonly type: 'still'; readonly data: { readonly at: string } }
  | { readonly type: 'note'; readonly data: Note }
  | { readonly type: 'released'; readonly data: { readonly at: string; readonly how: 'put_back' | 'not_in_time'; readonly queue: string; readonly title: LocalizedText; readonly note?: Note; readonly record: number } }
  | { readonly type: 'closed'; readonly data: { readonly at: string; readonly end: CaseEnd; readonly note?: Note; readonly record: number } }
  | { readonly type: 'fetched'; readonly data: { readonly upTo: number; /** What is beyond that, past something that waits. */ readonly also?: readonly number[] } }
  | { readonly type: 'passed'; readonly data: { readonly past: readonly Past[] } }
  | { readonly type: 'sent'; readonly data: { readonly upTo: number; readonly failed?: true; /** Why, in a word of the channel. */ readonly why?: string; /** Only this one, past something in the case that waits. */ readonly alone?: true; readonly behind?: readonly string[] } }
  | { readonly type: 'suggested'; readonly data: { readonly items: readonly Suggested[] } }
  | { readonly type: 'worded'; readonly data: { readonly text: string; readonly whole: boolean; readonly model: string } }
  | { readonly type: 'emptied'; readonly data: { readonly row: JsonObject } };

/** Something that is said to the customer: the words of a person, or what became of the case, which the engine words. */
export interface Said {
  readonly sequence: number;
  readonly at: string;
  readonly level: AuthLevel;
  readonly what: 'message' | 'taken' | 'released' | 'closed';
  readonly text?: string;
  readonly end?: CaseEnd;
  readonly title: LocalizedText;
}

export interface CaseState {
  readonly id: string;
  /** Of the last event that was seen: what is added next is added over it. */
  readonly sequence: number;
  readonly phase: CasePhase;
  readonly opening: Omit<Opening, 'lines'> & { readonly at: string };
  readonly queue: string;
  readonly title: LocalizedText;
  readonly reasons: readonly CaseReason[];
  /** The highest level at which its customer was there. */
  readonly level: AuthLevel;
  readonly lines: readonly (Line & { readonly sequence: number })[];
  readonly notes: readonly Note[];
  readonly said: readonly Said[];
  readonly chars: number;
  /** When it last began to wait. Its place in the queue goes by the opening. */
  readonly waitsSince: string;
  readonly holder?: { readonly id: string; readonly persons: readonly string[]; readonly since: string; readonly actedAt: string };
  /** Since when the customer waits for a person's answer. */
  readonly owedSince?: string;
  /** The last time anybody wrote. */
  readonly lastAt: string;
  readonly endedAt: string;
  readonly end?: CaseEnd;
  /** Up to which event the customer has fetched, and has been sent, what is said to them. */
  readonly fetched: number;
  /** What they have beyond that. */
  readonly also: readonly number[];
  /** What was given past something that waited. It says nothing of whether they have it. */
  readonly past: readonly Past[];
  readonly sent: number;
  /** A message a channel could not send: it and what follows wait until the customer fetches them. */
  readonly stuck?: number;
  /** Why it could not, as far as the channel says. */
  readonly stuckWhy?: string;
  /** What a model wrote of the facts. `whole`: it was given every line. */
  readonly worded?: { readonly text: string; readonly whole: boolean; readonly model: string };
  /** What was last offered as an answer. */
  readonly suggested?: readonly Suggested[];
  /** The text is gone, and this is what remains. */
  readonly emptied?: CaseRow;
}

/** What a list shows. `state`, `queue`, `since` and `endedAt` are the fields it is found by, and stay readable in the store. */
export interface CaseRow {
  readonly id: string;
  readonly state: CasePhase;
  readonly queue: string;
  /** The place in the queue: when it was opened. */
  readonly since: string;
  readonly endedAt: string;
  readonly sequence: number;
  readonly title: LocalizedText;
  readonly reasons: readonly CaseReason[];
  readonly customerId?: string;
  readonly key: string;
  readonly persons: readonly string[];
  readonly level: AuthLevel;
  readonly locale: Locale;
  readonly holder?: { readonly id: string; readonly since: string };
  readonly last?: { readonly from: LineFrom; readonly at: string };
  readonly owedSince?: string;
  readonly lines: number;
  readonly end?: CaseEnd;
  readonly times: CaseTimes;
}

const DAY = 86_400_000;
/** Times and sizes a case is held to. */
export const CASE_BOUNDS = Object.freeze({
  openMs: 30 * DAY, silentMs: DAY, textMs: 90 * DAY, textUnknownMs: DAY,
  open: 500, openUnknown: 100, held: 10, lines: 300, staffLines: 20, reasons: 50, notes: 50, chars: 256 * 1024, roomChars: 24 * 1024, exchanges: 20, lineChars: 8000, noteChars: 1000, messageChars: 2000, ended: 5, ahead: 50,
});
