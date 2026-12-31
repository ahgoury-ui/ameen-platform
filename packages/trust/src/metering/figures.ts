/** The figures of a period: numbers, and nothing that names a customer, a session or a text. */

/** What the calls to models between two records of the usage add up to, as the ledger states it. */
export interface ModelsCounted {
  readonly after: number;
  readonly through: number;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Exact decimal text, by currency. */
  readonly costs: Readonly<Record<string, string>>;
  /** Calls of routes that have no price. */
  readonly unpriced: number;
}

export interface Figures {
  readonly conversations: number;
  readonly turns: number;
  /** Changes that were carried out, and reads. */
  readonly actions: number;
  readonly reads: number;
  /** Milliseconds of sound: what customers said, and what was spoken to them. */
  readonly heardMs: number;
  readonly spokenMs: number;
  /** Milliseconds of calls in which a caller listened or was listened to. */
  readonly callMs: number;
  /** By kind of channel. */
  readonly messages: Readonly<Record<string, number>>;
  /** How many of these belong to a period that was closed when they were recorded. */
  readonly late: number;
  /** Turns that were counted, and taken off because the customer had to wait for us. */
  readonly takenOff: number;
  readonly models: readonly ModelsCounted[];
}

export const NO_FIGURES: Figures = Object.freeze({ conversations: 0, turns: 0, actions: 0, reads: 0, heardMs: 0, spokenMs: 0, callMs: 0, messages: Object.freeze({}), late: 0, takenOff: 0, models: Object.freeze([]) });

/** Kind of channel of an entry that names none: it is older than this count. */
export const NO_CHANNEL = 'not_known';

type Numbers = Omit<Figures, 'messages' | 'models'>;
export interface More extends Partial<Numbers> {
  readonly channel?: string;
  readonly messages?: number;
  readonly models?: ModelsCounted;
}

export function plusFigures(to: Figures, more: More): Figures {
  const { channel = NO_CHANNEL, messages, models, ...numbers } = more;
  const sums = Object.fromEntries(Object.entries(numbers).map(([name, value]) => [name, to[name as keyof Numbers] + (value ?? 0)]));
  return {
    ...to,
    ...sums,
    ...(messages === undefined ? {} : { messages: { ...to.messages, [channel]: (Object.hasOwn(to.messages, channel) ? (to.messages[channel] ?? 0) : 0) + messages } }),
    ...(models === undefined ? {} : { models: [...to.models, models] }),
  };
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isPeriod = (value: unknown): value is string => typeof value === 'string' && PERIOD.test(value);
/** The calendar month of a time, in UTC. */
export const periodOf = (time: number | string): string => new Date(time).toISOString().slice(0, 7);
export function periodAfter(period: string): string {
  const [year = 0, month = 0] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
}
/** The first moment after a period. */
export const endOf = (period: string): number => Date.parse(`${periodAfter(period)}-01T00:00:00.000Z`);

