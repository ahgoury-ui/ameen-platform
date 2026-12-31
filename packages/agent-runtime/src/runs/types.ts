/**
 * A run of a workflow as it is kept: one document of the tenant's store, changed only over the
 * version that was read. It holds no token, neither a caller's nor that of a confirmation, and not
 * the id of a session. Decision 0122.
 */
import type { AuthLevel, JsonObject, JsonValue, Locale, LocalizedText, SlotDef } from '@ameen/kernel';

export type StepKind = 'ask' | 'action' | 'approval' | 'wait' | 'notify' | 'branch' | 'say' | 'handoff' | 'end';
export type Comparison = 'eq' | 'in' | 'lt' | 'lte' | 'gt' | 'gte';

export interface CaseView {
  readonly from: string;
  readonly op: Comparison;
  readonly value: JsonValue;
  readonly next: string;
}

/** A step as the pack says it. The loader checked that each kind has what it needs. */
export interface StepView {
  readonly id: string;
  readonly kind: StepKind;
  readonly slots?: readonly SlotDef[];
  readonly action?: string;
  readonly arguments?: Readonly<Record<string, { readonly from?: string; readonly value?: JsonValue }>>;
  readonly text?: LocalizedText;
  readonly queue?: string;
  readonly next?: string;
  readonly onFailure?: string;
  readonly covers?: string;
  readonly within?: string;
  readonly event?: string;
  readonly onRefused?: string;
  readonly onExpired?: string;
  readonly cases?: readonly CaseView[];
}

export interface FlowView {
  readonly id: string;
  readonly pack: string;
  readonly title: LocalizedText;
  readonly start: string;
  readonly steps: readonly StepView[];
  /** Over all of it, as the pack or the overlay said it. */
  readonly digest: string;
}

/** The workflow as it was when the run began. */
export interface PinnedFlow extends FlowView {
  readonly packVersion: string;
}

/**
 * What a run waits for:
 * - `customer`: an answer, a yes, or that they are there at all;
 * - `approval`: a decision of staff; `event`; `time`;
 * - `second`: the second person that policy asked for at the gateway;
 * - `outcome`: staff who find out what became of an action nobody knows the end of.
 */
export type WaitFor = 'customer' | 'approval' | 'event' | 'time' | 'second' | 'outcome';

export interface Wait {
  readonly for: WaitFor;
  /** Until when, in milliseconds. A limit in the time of the platform, which does not stand still. */
  readonly until: number;
  /** For the customer: a value, the yes to an action with its values, or their presence, because an action cannot be asked for without them. */
  readonly what?: 'value' | 'assent' | 'presence';
  readonly slot?: string;
  readonly event?: string;
  /** For an approval: the action step it covers, and the digest of the action with its values. */
  readonly covers?: string;
  readonly digest?: string;
  readonly askedAt?: string;
}

/** A request that was, or was about to be, given to the gateway. Written before it is sent. */
export interface Sending {
  readonly step: string;
  /** The place of the step among those the run has taken, and the number of the try. */
  readonly taken: number;
  readonly attempt: number;
  readonly key: string;
  readonly action: string;
  readonly digest: string;
  readonly args: JsonObject;
  readonly since: string;
  /** Sent in a turn of the customer. */
  readonly present?: true;
}

export interface Assent {
  readonly step: string;
  readonly digest: string;
  readonly at: string;
}

export interface Decision {
  readonly step: string;
  /** Which visit of the step it answers: a workflow may come to it twice. */
  readonly taken: number;
  readonly covers: string;
  readonly digest: string;
  readonly accepted: boolean;
  readonly by: string;
  /** Everyone the one who decided counts as. */
  readonly persons: readonly string[];
  /** The place in the ledger of the record of it, which was there first. */
  readonly record: number;
  readonly at: string;
}

export type RunEnd = 'completed' | 'handed_off' | 'failed' | 'unknown' | 'cancelled' | 'expired' | 'withdrawn';

export interface RunRecord {
  readonly id: string;
  readonly flow: PinnedFlow;
  readonly customerId: string;
  /** The highest level of sign-in at which its customer was there. Below it nothing of the run is shown. */
  readonly level: AuthLevel;
  readonly locale: Locale;
  /** Everyone the run counts as: none of them decides on an approval of it. */
  readonly persons: readonly string[];
  readonly startedAt: string;
  readonly at: string;
  /** How many steps were taken. */
  readonly taken: number;
  readonly history: readonly { readonly step: string; readonly at: string; /** Why it did not come to what it was for. */ readonly failed?: string; /** Something of its result was too large to keep. A step that reads that ends the run. */ readonly notKept?: true }[];
  /** A field the store finds a run by: what it waits for, `nobody` while it goes on, `ended`. */
  readonly waitsFor: WaitFor | 'nobody' | 'ended';
  /** The other: the time a run ended, and an empty text before. */
  readonly endedAt: string;
  readonly wait?: Wait;
  /** Before this moment nothing is to be done for it, unless the customer comes. In milliseconds. */
  readonly lookAt?: number;
  /** `job`: the time of the job that was queued when the run was taken. */
  readonly lease?: { readonly holder: string; readonly until: number; readonly job?: number };
  /** What the customer gave and what later steps read of results, by step. Gone when the run ends. */
  readonly values: Readonly<Record<string, JsonObject>>;
  readonly sending?: Sending;
  readonly assent?: Assent;
  /** The action step staff approved, with the digest of what they saw. */
  readonly approved?: { readonly step: string; readonly digest: string };
  /** For the step the run is at: requests that were written down, those of them that were cut off, and whether the customer was told to sign in once more. */
  readonly tries?: number;
  readonly cut?: number;
  readonly returned?: true;
  readonly decisions: readonly Decision[];
  /** Events that came before the run waited for them. */
  readonly events: readonly string[];
  /** Said while nobody was there: it stands before the next answer to the customer. */
  readonly said: readonly string[];
  readonly receipts: readonly string[];
  /** Something outside the conversation has happened for it. */
  readonly acted?: true;
  readonly outcome?: { readonly end: RunEnd; readonly reason?: string; readonly queue?: string };
}

/** Times and sizes a run is held to. What goes beyond ends it as failed. */
export const BOUNDS = Object.freeze({
  /** Of `runChars`, `flowChars` are for the workflow, as the loader holds it to. `roomChars` are kept free until a request is answered, so that what came of it is always written. */
  flowChars: 32 * 1024, roomChars: 8 * 1024, saidChars: 16 * 1024,
  steps: 200, atOnce: 16, runMs: 90 * 86_400_000, customerMs: 7 * 86_400_000, outcomeMs: 7 * 86_400_000, openRuns: 5, runChars: 96 * 1024, valueChars: 4 * 1024,
  attempts: 3, resendMs: 86_400_000, lookAgainMs: 5 * 60_000, outcomeLookMs: 15 * 60_000, said: 20, events: 16,
});

const MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** A time as a pack writes it, such as `48h`, in milliseconds. */
export const spanMs = (span: string): number => Number(span.slice(0, -1)) * (MS[span.slice(-1) as keyof typeof MS] ?? NaN);
