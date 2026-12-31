/**
 * Messages that arrived. Each is kept once, under a digest of the provider's id for it, before the
 * provider hears that we have it; a job of the store does the rest. What was written goes when it
 * was answered, and after a day in any case. That it was here is known for longer than the provider
 * repeats a notice, so that the same message is never two.
 */
import type { Content, Incoming, OutMessage } from '@ameen/channels';
import { ErrorCodes, isPlatformError, type CryptoRegistry, type JsonObject, type JobQueue, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { keyOf, type KeptCard } from './people.js';

export const INBOX = 'server.whatsapp.inbox';
export const SEEN = 'server.whatsapp.seen';
export const BUSY = 'server.whatsapp.busy';
export const WHATSAPP_QUEUE = 'server.whatsapp.lines';
const HOUR = 3_600_000;
const KEPT_MS = 26 * HOUR;
const SEEN_MS = 8 * 24 * HOUR;

/** `begun`: something may have been done for it, so it is ended before anything else of the line. `held`: the customer is asked for a consent first. `kept`: its answer waits for a sign-in. */
export type ItemState = 'new' | 'begun' | 'held' | 'answered' | 'kept';
/**
 * What a message makes of the conversation. It is written down with the answer and done after that:
 * until then the conversation is as the message found it, and whoever has to begin again with the
 * message comes to the same. Doing it twice changes nothing.
 */
export interface Then {
  /** The conversation it is about. When another has begun, nothing of this is done. */
  readonly session: string;
  /** `null`: nothing to press any more. Not there: as before. */
  readonly card?: KeptCard | null;
  readonly last?: { readonly startedAt: number; readonly refs: readonly string[] } | null;
  readonly noticed?: true;
  readonly asked?: true;
  readonly reminded?: true;
  readonly toldAt?: number;
  /** Digits that were not those of the page. `undefined` tries: they were the last. */
  readonly wrong?: { readonly digits: string; readonly tries?: number };
  /** The sign-in ends, and the conversation that begins is this. */
  readonly leaves?: string;
}
/** Whose sign-in an answer was made for. */
export interface MadeFor {
  readonly session: string;
  /** The customer, as a digest. */
  readonly whose: string;
}
/** One message on its way. `of`: what it is a part of. When a part did not arrive, what comes after it in the same is not sent. */
export interface Parcel {
  readonly ref: string;
  readonly of: string;
  readonly message: OutMessage;
}
export interface Item {
  readonly state: ItemState;
  /** When it was written, by the provider's clock, and when it came here. */
  readonly at: number;
  readonly seen: number;
  /** Digests of the ids, never the ids: those hold the number. */
  readonly id: string;
  readonly quotes?: string;
  readonly content: Content;
  /** The conversation in which it was begun with. */
  readonly session?: string;
  /** The digits of a sign-in were waited for when it was begun with, and it is such digits. It becomes no turn, whatever happens. */
  readonly digits?: true;
  /** What is to be sent, from the moment it is known until it was sent. */
  readonly out?: readonly Parcel[];
  readonly then?: Then;
  readonly madeFor?: MadeFor;
  /** Once that was sent, the message waits for a consent. */
  readonly holds?: true;
  /** Once that was sent, this waits for the customer to sign in again. */
  readonly keeps?: readonly Parcel[];
  readonly keepsFor?: MadeFor;
  /** How often it was held, and so had an answer before. What comes now is another. */
  readonly round?: number;
  /** The last message of a person that goes with it. */
  readonly people?: string;
  /** How often its turn could not be run. */
  readonly tries?: number;
  /** The turn whose answer said that it could not be given now. */
  readonly failedTurn?: string;
}
export interface Waiting {
  readonly key: string;
  readonly item: Item;
  readonly version: number;
}

export interface InboxDeps {
  readonly kv: KeyValueStore;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly now: () => number;
}
export interface Hold {
  /** `false` when it ran out and somebody else has it. */
  renew(): Promise<boolean>;
  release(): Promise<void>;
}
export interface Inbox {
  digest(providerId: string): string;
  /** Keeps a message and sees to it that it is looked at. Says whether it is new. */
  keep(scope: TenantScope, line: string, message: Incoming): Promise<boolean>;
  /** Takes a message back that somebody was erased beside. */
  drop(scope: TenantScope, line: string, message: Incoming): Promise<void>;
  /** Whether this very message was done with before. It can come back after that, from a notice that was on its way. */
  isDone(scope: TenantScope, line: string, item: Item): Promise<boolean>;
  /** Forgets what was written and remembers that it was here. */
  done(scope: TenantScope, line: string, waiting: Waiting): Promise<void>;
  /** The one that was begun with, or else the oldest that has something left to do. */
  next(scope: TenantScope, line: string): Promise<Waiting | undefined>;
  write(scope: TenantScope, waiting: Waiting, item: Item): Promise<Waiting>;
  /** What was held for a consent goes on. */
  release(scope: TenantScope, line: string): Promise<void>;
  /** Answers that were made for this customer and waited for them to sign in are sent. */
  give(scope: TenantScope, line: string, to: MadeFor): Promise<void>;
  /** One server at a time answers a line. `undefined` while another does. */
  hold(scope: TenantScope, line: string, forMs: number): Promise<Hold | undefined>;
  collect(scope: TenantScope, line: string): Promise<readonly Item[]>;
  forget(scope: TenantScope, line: string): Promise<number>;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

async function holdLine({ kv, crypto }: Pick<InboxDeps, 'kv' | 'crypto'>, scope: TenantScope, key: string, forMs: number): Promise<Hold | undefined> {
  const mine = crypto.randomToken(16);
  let version = await kv.set(scope, BUSY, key, mine, { ifVersion: 0, ttlMs: forMs }).catch((error: unknown) => {
    if (isConflict(error)) return undefined;
    throw error;
  });
  if (version === undefined) return undefined;
  return {
    async renew() {
      try {
        version = await kv.set(scope, BUSY, key, mine, { ifVersion: version as number, ttlMs: forMs });
        return true;
      } catch (error) {
        if (isConflict(error)) return false;
        throw error;
      }
    },
    release: async () => void (await kv.delete(scope, BUSY, key, { ifVersion: version as number }).catch((error: unknown) => {
      if (!isConflict(error)) throw error;
    })),
  };
}

async function forgetLine(kv: KeyValueStore, scope: TenantScope, name: string): Promise<number> {
  let gone = 0;
  for (const namespace of [INBOX, SEEN]) {
    for (;;) {
      const { items } = await kv.list(scope, namespace, { prefix: `${name}.`, limit: 500 });
      if (items.length === 0) break;
      for (const { key } of items) if (await kv.delete(scope, namespace, key)) gone += 1;
    }
  }
  return gone;
}

async function* allOf(kv: KeyValueStore, scope: TenantScope, line: string): AsyncGenerator<Waiting> {
  let cursor: string | undefined;
  do {
    const page = await kv.list(scope, INBOX, { prefix: `${keyOf(line)}.`, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    for (const { key, value, version } of page.items) yield { key, item: value as unknown as Item, version };
    cursor = page.cursor;
  } while (cursor !== undefined);
}

export function createInbox({ kv, jobs, crypto, now }: InboxDeps): Inbox {
  const digest = (id: string): string => crypto.hash('sha-256', id).value;
  const keyFor = (line: string, { at, id }: Incoming): string => `${keyOf(line)}.${String(at).padStart(15, '0')}.${digest(id)}`;
  const seenKey = (line: string, id: string): string => `${keyOf(line)}.${id}`;
  const ttl = (item: Pick<Item, 'seen'>): number => Math.max(60_000, item.seen + KEPT_MS - now());

  const all = (scope: TenantScope, line: string): AsyncGenerator<Waiting> => allOf(kv, scope, line);
  const write: Inbox['write'] = async (scope, { key, version }, item) => ({ key, item, version: await kv.set(scope, INBOX, key, item as unknown as JsonObject, { ifVersion: version, ttlMs: ttl(item) }) });

  return {
    digest,
    async keep(scope, line, message) {
      const { at, quotes, content, id } = message;
      const [key, own] = [keyFor(line, message), digest(id)];
      if (await kv.get(scope, SEEN, seenKey(line, own))) return false;
      const item: Item = { state: 'new', at: Math.min(at, now()), seen: now(), id: own, ...(quotes === undefined ? {} : { quotes: digest(quotes) }), content };
      const isNew = await kv.set(scope, INBOX, key, item as unknown as JsonObject, { ifVersion: 0, ttlMs: KEPT_MS }).then(() => true, (error: unknown) => {
        if (isConflict(error)) return false;
        throw error;
      });
      // Also for one that is here already: a process may have stopped between the two writes, and the provider sends it again for that.
      await jobs.enqueue(scope, { queue: WHATSAPP_QUEUE, payload: { line: keyOf(line) }, dedupeKey: key });
      return isNew;
    },
    isDone: async (scope, line, { id }) => (await kv.get(scope, SEEN, seenKey(line, id))) !== undefined,
    async done(scope, line, { key, item }) {
      await kv.set(scope, SEEN, seenKey(line, item.id), 1, { ttlMs: SEEN_MS });
      await kv.delete(scope, INBOX, key);
    },
    drop: async (scope, line, message) => void (await kv.delete(scope, INBOX, keyFor(line, message))),
    async next(scope, line) {
      let oldest: Waiting | undefined;
      for await (const waiting of all(scope, line)) {
        const { state } = waiting.item;
        if (state === 'begun' || state === 'answered') return waiting;
        if (state === 'new') oldest ??= waiting;
      }
      return oldest;
    },
    write,
    async release(scope, line) {
      for await (const waiting of all(scope, line)) if (waiting.item.state === 'held') await write(scope, waiting, { ...waiting.item, state: 'new' });
    },
    async give(scope, line, to) {
      for await (const waiting of all(scope, line)) if (waiting.item.state === 'kept' && waiting.item.madeFor?.whose === to.whose) await write(scope, waiting, { ...waiting.item, state: 'answered', madeFor: to });
    },
    hold: (scope, line, forMs) => holdLine({ kv, crypto }, scope, keyOf(line), forMs),
    async collect(scope, line) {
      const found: Item[] = [];
      for await (const { item } of all(scope, line)) found.push(item);
      return found;
    },
    forget: (scope, line) => forgetLine(kv, scope, keyOf(line)),
  };
}
