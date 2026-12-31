/**
 * What the runtime keeps about a person, and how it is found, given out and erased: their sessions
 * with the open question and the last answers, and the record of each of their turns. All of it is
 * kept under digests, so an index names it by person.
 *
 * An erasure is never undone by a turn that runs. The turn notes itself in the index before it
 * asks whether the stamp it began with still holds; from then on every write of it is over
 * something the erasure removes or closes: its session, the place of its answer, its record.
 */
import { createPersonIndex, isPlatformError, ErrorCodes, personKey, sessionName, tenantIdOf, type CryptoRegistry, type DataSubjectSource, type ErasurePort, type EventLog, type JsonObject, type JsonValue, type KeyValueStore, type StoredEvent, type TenantScope } from '@ameen/kernel';
import { turnStream } from './journal.js';
import { RESULTS, SESSIONS, type SessionRecord, type SessionStore } from './session.js';

export const PERSON_SESSIONS = 'runtime.person_sessions';
export const PERSON_TURNS = 'runtime.person_turns';
const PAGE = 200;
const ATTEMPTS = 8;

export interface PeopleDeps {
  readonly kv: KeyValueStore;
  readonly events: EventLog;
  readonly crypto: CryptoRegistry;
  readonly erasures?: ErasurePort;
  /** The longest a session is kept. */
  readonly sessionMs: number;
}

export interface Entering {
  readonly customerId: string | undefined;
  readonly session: SessionStore;
  readonly turnId: string;
  readonly stamp: string | undefined;
}

export interface People {
  /** What a turn holds on to from its first moment. Rejects while the person is being erased. Nothing for somebody who has not signed in. */
  stamp(scope: TenantScope, customerId: string | undefined): Promise<string | undefined>;
  /** After the session was taken and before anything of the message is kept. Rejects, with the session given up, when the person was erased since the stamp. */
  enter(scope: TenantScope, entering: Entering): Promise<void>;
  /** The person as the record of a turn names them, so that retention can take the turn out of the index. */
  keyOf(scope: TenantScope, customerId: string | undefined): string | undefined;
  turnsOf(scope: TenantScope, subjectId: string): Promise<readonly string[]>;
  /** Takes a turn whose record is gone out of the index. */
  forgetTurn(scope: TenantScope, person: string, turnId: string): Promise<void>;
  readonly source: DataSubjectSource;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
const ENDED: readonly string[] = ['turn.completed', 'turn.abandoned'];

/** Whoever is given what is kept about a person must not be able to answer for them: the tokens of confirmations and the ids of questions stay here. */
function withoutTokens(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(withoutTokens);
  if (typeof value !== 'object' || value === null) return value;
  const { token: _token, question, ...rest } = value as JsonObject;
  const kept = Object.fromEntries(Object.entries(rest).map(([name, one]) => [name, withoutTokens(one)]));
  if (question === undefined) return kept;
  if (typeof question !== 'object' || question === null) return { ...kept, question };
  const { id: _id, digest: _digest, ...asked } = question as JsonObject;
  return { ...kept, question: asked };
}

/** The last event of a stream, when it still has one. */
export async function lastOf(events: Pick<EventLog, 'read' | 'bounds'>, scope: TenantScope, turnId: string): Promise<{ readonly last: number; readonly event?: StoredEvent }> {
  const { last } = await events.bounds(scope, turnStream(turnId));
  const [event] = last === 0 ? [] : await events.read(scope, turnStream(turnId), { afterSequence: last - 1, limit: 1 });
  return { last, ...(event ? { event } : {}) };
}

/** Closes the record of a turn, so that whoever runs it cannot add to it, and removes all of it. `false` when nothing was left of it. */
export async function closeTurn(events: EventLog, scope: TenantScope, turnId: string): Promise<boolean> {
  const stream = turnStream(turnId);
  for (let attempt = 1; ; attempt += 1) {
    const { last, event } = await lastOf(events, scope, turnId);
    if (last > 0 && !event) return false;
    try {
      const end = event && ENDED.includes(event.type) ? last : await events.append(scope, stream, [{ type: 'turn.erased', data: {} }], { expectedSequence: last });
      await events.trim(scope, stream, end + 1);
      return last > 0;
    } catch (error) {
      // The turn took its next step in between.
      if (!isConflict(error) || attempt >= ATTEMPTS) throw error;
    }
  }
}

async function* answersOf(kv: KeyValueStore, scope: TenantScope, sessionKey: string): AsyncGenerator<{ readonly key: string; readonly value: JsonValue }> {
  let cursor: string | undefined;
  do {
    const page = await kv.list(scope, RESULTS, { prefix: `${sessionKey}.`, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
    yield* page.items;
    cursor = page.cursor;
  } while (cursor !== undefined);
}

function sourceOf({ kv, events, crypto }: PeopleDeps): DataSubjectSource {
  const sessions = createPersonIndex(kv, crypto, PERSON_SESSIONS);
  const turns = createPersonIndex(kv, crypto, PERSON_TURNS);

  /** Takes the session away from whoever holds it: a turn that runs finds that it is not its any more. */
  async function takeAway(scope: TenantScope, sessionKey: string): Promise<number> {
    for (let attempt = 1; ; attempt += 1) {
      const entry = await kv.get<JsonObject>(scope, SESSIONS, sessionKey);
      if (!entry) return 0;
      try {
        await kv.delete(scope, SESSIONS, sessionKey, { ifVersion: entry.version });
        const { active } = entry.value as unknown as SessionRecord;
        if (active) await closeTurn(events, scope, active.turnId);
        return 1;
      } catch (error) {
        if (!isConflict(error) || attempt >= ATTEMPTS) throw error;
      }
    }
  }

  /** The message a turn began with, and its session by the name records have for it: the id is a secret. */
  const received = (scope: TenantScope, request: JsonValue | undefined): JsonValue => {
    if (typeof request !== 'object' || request === null) return null;
    const { sessionId, ...rest } = request as JsonObject;
    return { ...rest, ...(typeof sessionId === 'string' ? { sessionId: sessionName(crypto, tenantIdOf(scope), sessionId) } : {}) };
  };

  return {
    name: 'conversations',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      for (const key of await sessions.names(scope, subjectId)) {
        const session = (await kv.get<JsonObject>(scope, SESSIONS, key))?.value;
        if (session) found.push({ kind: 'session', ...(withoutTokens(session) as JsonObject) });
        for await (const { value } of answersOf(kv, scope, key)) if ((value as JsonObject)['response'] !== undefined) found.push({ kind: 'answer', ...(withoutTokens((value as JsonObject)['response'] as JsonObject) as JsonObject), ...((value as JsonObject)['message'] === undefined ? {} : { message: (value as JsonObject)['message'] as JsonObject }) });
      }
      for (const turnId of await turns.names(scope, subjectId)) {
        const { event } = await lastOf(events, scope, turnId);
        if (event?.type === 'turn.completed') found.push({ kind: 'turn', turnId, endedAt: event.recordedAt, sessionId: event.data['sessionId'] ?? null, trace: event.data['trace'] ?? null });
        else if (event && event.type !== 'turn.abandoned') found.push({ kind: 'running-turn', turnId, received: withoutTokens(received(scope, (await events.read(scope, turnStream(turnId), { limit: 1 }))[0]?.data['request'])) });
      }
      return found;
    },
    async erase(scope, subjectId) {
      let erased = 0;
      const keys = await sessions.names(scope, subjectId);
      // The sessions first: a turn that lost its session cannot begin a further step, and its answer finds no place.
      for (const key of keys) erased += await takeAway(scope, key);
      for (const turnId of await turns.names(scope, subjectId)) {
        if (await closeTurn(events, scope, turnId)) erased += 1;
        await turns.remove(scope, subjectId, turnId);
      }
      for (const key of keys) {
        for await (const { key: name } of answersOf(kv, scope, key)) if (await kv.delete(scope, RESULTS, name)) erased += 1;
        await sessions.remove(scope, subjectId, key);
      }
      return erased;
    },
  };
}

export function createPeople(deps: PeopleDeps): People {
  const { kv, crypto, erasures, sessionMs } = deps;
  const sessions = createPersonIndex(kv, crypto, PERSON_SESSIONS);
  const turns = createPersonIndex(kv, crypto, PERSON_TURNS);
  return Object.freeze({
    stamp: async (scope, customerId) => (customerId === undefined ? undefined : erasures?.stamp(scope, customerId)),
    async enter(scope, { customerId, session, turnId, stamp }) {
      await Promise.all([session.place(turnId), ...(customerId === undefined ? [] : [sessions.add(scope, customerId, session.key, { ttlMs: sessionMs }), turns.add(scope, customerId, turnId)])]);
      if (customerId === undefined || stamp === undefined) return;
      try {
        await erasures?.holds(scope, customerId, stamp);
      } catch (error) {
        await session.giveUp(turnId).catch(() => undefined);
        await turns.remove(scope, customerId, turnId).catch(() => undefined);
        await kv.delete(scope, RESULTS, `${session.key}.${turnId}`).catch(() => undefined);
        // Taken off the index only when nothing of it is left: an erasure that stopped before the answers finds them by it.
        const empty = async (): Promise<boolean> => (await kv.get(scope, SESSIONS, session.key)) === undefined && (await kv.list(scope, RESULTS, { prefix: `${session.key}.`, limit: 1 })).items.length === 0;
        if (await empty().catch(() => false)) await sessions.remove(scope, customerId, session.key).catch(() => undefined);
        throw error;
      }
    },
    keyOf: (scope, customerId) => (customerId === undefined ? undefined : personKey(crypto, scope, customerId)),
    turnsOf: (scope, subjectId) => turns.names(scope, subjectId),
    forgetTurn: (scope, person, turnId) => turns.removeKeyed(scope, person, turnId),
    source: sourceOf(deps),
  } satisfies People);
}
