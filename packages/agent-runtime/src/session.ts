/**
 * What a session keeps between turns, and who holds its turn. One record for each tenant, session
 * and customer, changed only by compare-and-set: one turn of a session runs at a time, and a turn
 * whose node stopped is taken up by the next that finds its time run out.
 */
import { ErrorCodes, PlatformError, canonicalJson, type CryptoRegistry, type JsonObject, type KeyValueStore, type TenantScope, type TurnRequest, type TurnResponse } from '@ameen/kernel';
import { EMPTY_DIALOGUE, type Dialogue } from './types.js';

const SESSIONS = 'runtime.sessions';
const RESULTS = 'runtime.results';
const KEYS = 'runtime.turns';
const MAX_NOTICES = 3;

export interface ActiveTurn {
  readonly turnId: string;
  readonly holder: string;
  readonly leaseUntil: number;
}

export interface SessionRecord {
  readonly active?: ActiveTurn;
  readonly dialogue: Dialogue;
  /** Turns that ended in this session. */
  readonly turns: number;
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
  /** The answer and the dialogue of an ended turn, kept for the same time as the session. */
  keepResult(turnId: string, response: TurnResponse, dialogue: Dialogue): Promise<void>;
  result(turnId: string): Promise<{ readonly response: TurnResponse; readonly dialogue: Dialogue } | undefined>;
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
function resultsOf(deps: SessionDeps, scope: TenantScope, key: string, ttlMs: number): Pick<SessionStore, 'keepResult' | 'result' | 'claimKey' | 'moveKey'> {
  const { kv } = deps;
  const keyName = (idempotencyKey: string): string => `${key}.${deps.crypto.formatDigest(deps.crypto.hash('sha-256', idempotencyKey)).replace(/^[^:]*:/, '')}`;
  return {
    async keepResult(turnId, response, dialogue) {
      await kv.set(scope, RESULTS, `${key}.${turnId}`, { response, dialogue } as unknown as JsonObject, { ttlMs });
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
      return entry ? (entry.value as unknown as { response: TurnResponse; dialogue: Dialogue }) : undefined;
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
      const taken: SessionRecord = { ...record, active: { turnId, holder: deps.holder, leaseUntil: deps.now() + deps.leaseMs } };
      return (await write(taken, version)) ? taken : undefined;
    },
    async release(turnId, dialogue, handover = {}) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { record, version } = await read();
        if (record.active?.turnId !== turnId) return false;
        const notices = [...(record.notices ?? []).filter((notice) => !(handover.told ?? []).includes(notice.turnId)), ...(handover.add ? [handover.add] : [])].slice(-MAX_NOTICES);
        if (await write({ dialogue, turns: record.turns + 1, ...(notices.length > 0 ? { notices } : {}) }, version)) return true;
      }
      return false;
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
