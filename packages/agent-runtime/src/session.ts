/**
 * What a session keeps between turns, and who holds its turn. One record for each tenant, session
 * and customer, changed only by compare-and-set: one turn of a session runs at a time, and a turn
 * whose node stopped is taken up by the next that finds its time run out.
 */
import { ErrorCodes, PlatformError, canonicalJson, type CryptoRegistry, type JsonObject, type KeyValueStore, type TenantScope, type TurnRequest, type TurnResponse } from '@ameen/kernel';
import type { Exchange } from './cases/history.js';
import { TurnLost } from './journal.js';
import { EMPTY_DIALOGUE, type Dialogue } from './types.js';

export const SESSIONS = 'runtime.sessions';
export const RESULTS = 'runtime.results';
const KEYS = 'runtime.turns';
const MAX_NOTICES = 3;

export interface ActiveTurn {
  readonly turnId: string;
  readonly holder: string;
  readonly leaseUntil: number;
}

export interface SessionRecord {
  /** When its first turn began. Not known of a session that is older than this field. */
  readonly startedAt?: number;
  readonly active?: ActiveTurn;
  readonly dialogue: Dialogue;
  /** When the conversation that is counted now began: with a turn, and for a day. */
  readonly conversation?: number;
  /** Turns that ended in this session. */
  readonly turns: number;
  /** The last turn that ended the ordinary way: with its own reply, and with the session given back by the node that ran it. A question is open only when this turn showed it. */
  readonly last?: string;
  /** Answers of turns that ended with nobody there to read them: the next answer of the session begins with them. */
  readonly notices?: readonly Notice[];
}

/** The answer of a turn that was taken up again after its node stopped. */
export interface Notice {
  readonly turnId: string;
  readonly text: string;
  readonly receiptIds: readonly string[];
}

export interface Handover {
  /** A notice to keep for the next answer. */
  readonly add?: Notice;
  /** Turns whose notices were told and are kept no longer. */
  readonly told?: readonly string[];
  /** The turn ended the ordinary way: it becomes the session's `last`. */
  readonly ordinary?: boolean;
  /** The turn began a conversation, at this time. */
  readonly began?: number;
  /** The assistant said nothing in it: whoever talks to it next is still to be told what it is. */
  readonly aside?: boolean;
}

/** What is kept of an ended turn. For a tenant with queues, the message and what the gateway did too: they go into a case that is opened later. */
export interface Kept extends Exchange {
  readonly response: TurnResponse;
  readonly dialogue: Dialogue;
  /** What is said in place of `response` when the reply never reached the customer and the turn left a question open: the same, with the question closed. */
  readonly unseen?: TurnResponse;
  /** The turn was a person's to answer: nothing of it is added to a case once more. */
  readonly aside?: true;
}

export interface SessionStore {
  readonly key: string;
  read(): Promise<{ readonly record: SessionRecord; readonly version: number }>;
  /** Takes the session for a turn. `undefined` when another turn got it first. */
  take(turnId: string, version: number, record: SessionRecord, replaces?: ActiveTurn): Promise<SessionRecord | undefined>;
  /** Gives the session back with the dialogue the turn left. `false` when the turn no longer holds it. */
  release(turnId: string, dialogue: Dialogue, handover?: Handover): Promise<boolean>;
  /** Forgets the notice of a turn whose answer reached the customer another way. */
  delivered(turnId: string): Promise<void>;
  /** Gives the session up as if the turn had never taken it: for a turn that may keep nothing. */
  giveUp(turnId: string): Promise<void>;
  /** Makes the place for the answer of a turn, before anything of the turn is kept. */
  place(turnId: string): Promise<void>;
  /** The answer and the dialogue of an ended turn, kept for the same time as the session, in its place. `TurnLost` when the place is gone: the person was erased. */
  keepResult(turnId: string, kept: Kept): Promise<void>;
  result(turnId: string): Promise<Kept | undefined>;
  /** Ties a channel's idempotency key to a turn. Returns the turn that has it: this one, or an earlier one. */
  claimKey(idempotencyKey: string, turnId: string): Promise<string>;
  /** Gives the key of a delivery that never began a turn to this one. `false` when something else happened to the key meanwhile. */
  moveKey(idempotencyKey: string, from: string, turnId: string): Promise<boolean>;
}

const isConflict = (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.CONFLICT;

export interface SessionDeps {
  readonly kv: KeyValueStore;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
  readonly holder: string;
  readonly leaseMs: number;
  readonly sessionMs: number;
}

/** A session belongs to a customer: the same session id for another customer is another session, with nothing of the first. */
export function sessionKeyOf(crypto: CryptoRegistry, request: Pick<TurnRequest, 'sessionId' | 'customer'>): string {
  return crypto.formatDigest(crypto.hash('sha-256', canonicalJson([request.sessionId, request.customer.id ?? null]))).replace(/^[^:]*:/, '');
}

/** The answers of ended turns, and the keys channels give their messages. */
function resultsOf(deps: SessionDeps, scope: TenantScope, key: string, ttlMs: number): Pick<SessionStore, 'place' | 'keepResult' | 'result' | 'claimKey' | 'moveKey'> {
  const { kv } = deps;
  const keyName = (idempotencyKey: string): string => `${key}.${deps.crypto.formatDigest(deps.crypto.hash('sha-256', idempotencyKey)).replace(/^[^:]*:/, '')}`;
  return {
    async place(turnId) {
      // A turn that is taken up again has its place already.
      await kv.set(scope, RESULTS, `${key}.${turnId}`, {}, { ifVersion: 0, ttlMs }).catch((error: unknown) => {
        if (!isConflict(error)) throw error;
      });
    },
    async keepResult(turnId, kept) {
      const place = await kv.get(scope, RESULTS, `${key}.${turnId}`);
      if (!place) throw new TurnLost();
      await kv.set(scope, RESULTS, `${key}.${turnId}`, kept as unknown as JsonObject, { ifVersion: place.version, ttlMs }).catch((error: unknown) => {
        throw isConflict(error) ? new TurnLost() : error;
      });
    },
    async moveKey(idempotencyKey, from, turnId) {
      const name = keyName(idempotencyKey);
      const entry = await kv.get<JsonObject>(scope, KEYS, name);
      if (!entry || entry.value['turnId'] !== from) return false;
      try {
        await kv.set(scope, KEYS, name, { turnId }, { ifVersion: entry.version, ttlMs });
        return true;
      } catch (error) {
        if (isConflict(error)) return false;
        throw error;
      }
    },
    async result(turnId) {
      const entry = await kv.get<JsonObject>(scope, RESULTS, `${key}.${turnId}`);
      return entry?.value['response'] === undefined ? undefined : (entry.value as unknown as Kept);
    },
    async claimKey(idempotencyKey, turnId) {
      const name = keyName(idempotencyKey);
      try {
        await kv.set(scope, KEYS, name, { turnId }, { ifVersion: 0, ttlMs });
        return turnId;
      } catch (error) {
        if (!isConflict(error)) throw error;
        return String((await kv.get<JsonObject>(scope, KEYS, name))?.value['turnId'] ?? turnId);
      }
    },
  };
}

export function openSession(deps: SessionDeps, scope: TenantScope, key: string): SessionStore {
  const { kv } = deps;
  const ttlMs = deps.sessionMs;
  const read: SessionStore['read'] = async () => {
    const entry = await kv.get<JsonObject>(scope, SESSIONS, key);
    return entry ? { record: entry.value as unknown as SessionRecord, version: entry.version } : { record: { dialogue: EMPTY_DIALOGUE, turns: 0 }, version: 0 };
  };
  const write = async (record: SessionRecord, version: number): Promise<boolean> => {
    try {
      await kv.set(scope, SESSIONS, key, record as unknown as JsonObject, { ifVersion: version, ttlMs });
      return true;
    } catch (error) {
      if (isConflict(error)) return false;
      throw error;
    }
  };
  return {
    key,
    read,
    async take(turnId, version, record, replaces) {
      if (record.active && record.active.turnId !== replaces?.turnId) return undefined;
      const taken: SessionRecord = { ...record, ...(version === 0 ? { startedAt: deps.now() } : {}), active: { turnId, holder: deps.holder, leaseUntil: deps.now() + deps.leaseMs } };
      return (await write(taken, version)) ? taken : undefined;
    },
    async release(turnId, dialogue, handover = {}) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { record, version } = await read();
        if (record.active?.turnId !== turnId) return false;
        const notices = [...(record.notices ?? []).filter((notice) => !(handover.told ?? []).includes(notice.turnId)), ...(handover.add && handover.add.text !== '' ? [handover.add] : [])].slice(-MAX_NOTICES);
        const conversation = handover.began ?? record.conversation;
        const last = handover.ordinary === true ? turnId : record.last;
        if (await write({ ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }), ...(conversation === undefined ? {} : { conversation }), dialogue, turns: record.turns + (handover.aside === true ? 0 : 1), ...(last === undefined ? {} : { last }), ...(notices.length > 0 ? { notices } : {}) }, version)) return true;
      }
      return false;
    },
    async giveUp(turnId) {
      const { record, version } = await read();
      if (record.active?.turnId === turnId) await kv.delete(scope, SESSIONS, key, { ifVersion: version });
    },
    async delivered(turnId) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { record, version } = await read();
        if (!(record.notices ?? []).some((notice) => notice.turnId === turnId)) return;
        const notices = (record.notices ?? []).filter((notice) => notice.turnId !== turnId);
        const { notices: _old, ...rest } = record;
        if (await write({ ...rest, ...(notices.length > 0 ? { notices } : {}) }, version)) return;
      }
    },
    ...resultsOf(deps, scope, key, ttlMs),
  };
}
