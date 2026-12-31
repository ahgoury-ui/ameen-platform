/**
 * Where cases are kept. The stream of a case decides; whoever changes it adds the next event over
 * the last one they saw, so of two at once one is refused. A document finds the case, made from the
 * stream: a job that puts it right is queued before every event. A pointer names the one open case
 * of a customer, or of a conversation of somebody who is not known. Decision 0123.
 */
import {
  ErrorCodes, createPersonIndex, isPlatformError, personKey,
  type CryptoRegistry, type DocumentQuery, type DocumentStore, type ErasurePort, type EventLog, type JobQueue, type JsonObject, type KeyValueStore, type NewEvent, type PersonIndex, type StoredEvent, type TenantScope,
} from '@ameen/kernel';
import { after, dueOf, foldCase, rowOf } from './fold.js';
import { CASE_BOUNDS, type CaseEvent, type CaseRow, type CaseState, type Opening } from './types.js';

export const CASES = 'runtime.cases';
export const PERSON_CASES = 'runtime.person_cases';
export const OPEN_CASES = 'runtime.open_cases';
export const caseStream = (id: string): string => `runtime.case.${id}`;

/** How soon a case is looked at after it changed, should the one who changed it have stopped in between. */
const RIGHT_MS = 15_000;
const PAGE = 200;
const ATTEMPTS = 8;

/** Somebody else changed the case first, or it was erased. */
export class CaseMoved extends Error {
  constructor() {
    super('the case is not as it was seen');
    this.name = 'CaseMoved';
  }
}
/** No place is left for another open case. */
export class CasesFull extends Error {
  constructor() {
    super('no place is left for a case');
    this.name = 'CasesFull';
  }
}

/** The cases of one person or conversation: the one that is open, and those that ended with something the customer has not fetched. */
export interface Pointer {
  readonly open?: string;
  readonly unsaid?: readonly string[];
}
export interface CaseStoreDeps {
  readonly events: EventLog;
  readonly documents: DocumentStore;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly kv: KeyValueStore;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
  readonly erasures?: ErasurePort;
}
export interface CaseJob {
  readonly caseId: string;
  /** For when it was queued. */
  readonly at: number;
  /** It is for the summary a model words, and for nothing else. */
  readonly words?: true;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
const quiet = (): undefined => undefined;

export class CaseStore {
  readonly #deps: CaseStoreDeps;
  readonly #persons: PersonIndex;

  constructor(deps: CaseStoreDeps) {
    this.#deps = deps;
    this.#persons = createPersonIndex(deps.kv, deps.crypto, PERSON_CASES);
  }

  /** What a pointer goes by: the person, or the conversation of somebody who is not known. */
  keyOf(scope: TenantScope, customerId: string | undefined, session: string): string {
    return customerId === undefined ? `s.${session}` : `p.${personKey(this.#deps.crypto, scope, customerId)}`;
  }

  async #events(scope: TenantScope, id: string): Promise<{ readonly events: readonly StoredEvent[]; readonly last: number }> {
    const events: StoredEvent[] = [];
    const { last, firstRetained } = await this.#deps.events.bounds(scope, caseStream(id));
    for (let from = firstRetained - 1; from < last; ) {
      const page = await this.#deps.events.read(scope, caseStream(id), { afterSequence: from, limit: PAGE });
      events.push(...page);
      if (page.length === 0) break;
      from = page.at(-1)?.sequence ?? last;
    }
    return { events, last };
  }

  /** The case as its events say. `undefined` when there never was one, or it was erased. */
  async read(scope: TenantScope, id: string): Promise<CaseState | undefined> {
    return foldCase((await this.#events(scope, id)).events);
  }

  async pointer(scope: TenantScope, key: string): Promise<{ readonly value: Pointer; readonly version: number }> {
    const entry = await this.#deps.kv.get<JsonObject>(scope, OPEN_CASES, key);
    return { value: (entry?.value ?? {}) as Pointer, version: entry?.version ?? 0 };
  }

  /** The case that is open, and those that ended with something still to be said. */
  async of(scope: TenantScope, key: string): Promise<{ readonly open?: CaseState; readonly ended: readonly CaseState[] }> {
    const { value } = await this.pointer(scope, key);
    const found = (await Promise.all([...(value.unsaid ?? []), ...(value.open === undefined ? [] : [value.open])].map((id) => this.read(scope, id)))).filter((state) => state !== undefined);
    const open = found.find(({ phase }) => phase !== 'closed');
    return { ...(open ? { open } : {}), ended: found.filter(({ phase }) => phase === 'closed') };
  }

  /** The job that puts the document right and does what is due. One for each own time: a second with the same key is not added. */
  async #queue(scope: TenantScope, id: string, at: number, key?: string): Promise<void> {
    await this.#deps.jobs.enqueue(scope, { queue: CASES, payload: { caseId: id, at }, runAt: new Date(at).toISOString(), ...(key === undefined ? {} : { dedupeKey: `${id}.${key}` }) });
  }

  /** Has the case looked at when its next own time comes. `again`: for the job of that very time, which came too early by this clock and is no reason to leave it out. */
  async wake(scope: TenantScope, state: CaseState, again = false): Promise<void> {
    const due = dueOf(state);
    if (due) await this.#queue(scope, state.id, due.at, again ? undefined : String(due.at));
  }

  /** Has it looked at now, or soon after a change, should the one who makes it stop in between. */
  async soon(scope: TenantScope, id: string, at = this.#deps.now()): Promise<void> {
    await this.#queue(scope, id, at);
  }

  /** Has a model asked for its summary. Once for a case, by a job of its own, so that nothing that is due waits for a model. */
  async askWords(scope: TenantScope, id: string): Promise<void> {
    const at = this.#deps.now();
    await this.#deps.jobs.enqueue(scope, { queue: CASES, payload: { caseId: id, at, words: true }, runAt: new Date(at).toISOString(), dedupeKey: `${id}.words` });
  }

  async #write(scope: TenantScope, id: string, events: readonly CaseEvent[], expected: number): Promise<number> {
    try {
      return await this.#deps.events.append(scope, caseStream(id), events as unknown as NewEvent[], { expectedSequence: expected });
    } catch (error) {
      throw isConflict(error) ? new CaseMoved() : error;
    }
  }

  /** Adds to a case, over what was seen of it. The jobs are there first. */
  async add(scope: TenantScope, seen: CaseState, ...events: readonly CaseEvent[]): Promise<CaseState> {
    const next = events.reduce((state, event, index) => after(state, { event, sequence: seen.sequence + index + 1 }), seen);
    // What the customer has fetched changes nothing that a list shows, and no time.
    const only = events.every(({ type }) => type === 'fetched' || type === 'passed' || type === 'sent');
    if (!only) {
      await this.soon(scope, seen.id, this.#deps.now() + RIGHT_MS);
      await this.wake(scope, next);
    }
    await this.#write(scope, seen.id, events, seen.sequence);
    if (only) return next;
    if (next.phase === 'closed' && seen.phase !== 'closed') await this.#pointAway(scope, next).catch(quiet);
    await this.project(scope, next).catch(quiet);
    return next;
  }

  /** Writes the document over an older one, and never over a newer. One of a case that was erased meanwhile does not stay. */
  async project(scope: TenantScope, state: CaseState): Promise<void> {
    const { documents } = this.#deps;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const found = await documents.get<JsonObject>(scope, CASES, state.id);
      if (found && Number(found.value['sequence']) >= state.sequence) return;
      try {
        await documents.put(scope, CASES, state.id, JSON.parse(JSON.stringify(rowOf(state))) as JsonObject, { ifVersion: found?.version ?? 0 });
        if (!found && (await this.#gone(scope, state.id))) await documents.delete(scope, CASES, state.id);
        return;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
  }

  async #gone(scope: TenantScope, id: string): Promise<boolean> {
    const { last, firstRetained } = await this.#deps.events.bounds(scope, caseStream(id));
    return firstRetained > last;
  }

  /** The cases that are open, by their pointers, counted no further than the most there may be. */
  async #isFull(scope: TenantScope, key: string): Promise<boolean> {
    let [all, unknown, cursor]: [number, number, string | undefined] = [0, 0, undefined];
    do {
      const page: Awaited<ReturnType<KeyValueStore['list']>> = await this.#deps.kv.list(scope, OPEN_CASES, { limit: 500, ...(cursor === undefined ? {} : { cursor }) });
      for (const entry of page.items) {
        if ((entry.value as Pointer).open === undefined) continue;
        all += 1;
        if (entry.key.startsWith('s.')) unknown += 1;
      }
      cursor = page.cursor;
    } while (cursor !== undefined && all < CASE_BOUNDS.open);
    return all >= CASE_BOUNDS.open || (key.startsWith('s.') && unknown >= CASE_BOUNDS.openUnknown);
  }

  /**
   * Opens a case, or finds the one there is: that of the same turn or run, which was begun before,
   * or another that is open for the customer. The index is written first, so that nothing is kept
   * that a request about the person does not find. Rejects when the person was erased meanwhile.
   */
  async open(scope: TenantScope, opening: Opening): Promise<{ readonly state: CaseState; readonly how: 'opened' | 'there' }> {
    const { id, key, customerId, stamp } = opening;
    let mine = await this.read(scope, id);
    // It was opened before, and has ended since: a second one is not opened for the same.
    if (mine?.phase === 'closed') return { state: mine, how: 'opened' };
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const { value, version } = await this.pointer(scope, key);
      const other = value.open === undefined || value.open === id ? undefined : await this.read(scope, value.open);
      if (other && other.phase !== 'closed') {
        if (mine) await this.#remove(scope, id, customerId);
        return { state: other, how: 'there' };
      }
      if (!mine) {
        if (await this.#isFull(scope, key)) throw new CasesFull();
        mine = await this.#begin(scope, opening);
      }
      try {
        if (value.open !== id) await this.#deps.kv.set(scope, OPEN_CASES, key, { open: id, unsaid: this.#unsaid(value, other?.id) }, { ifVersion: version });
      } catch (error) {
        if (isConflict(error)) continue;
        throw error;
      }
      if (customerId !== undefined && stamp !== undefined) {
        await this.#deps.erasures?.holds(scope, customerId, stamp).catch(async (error: unknown) => {
          await this.erase(scope, customerId);
          throw error;
        });
      }
      await this.project(scope, mine).catch(quiet);
      return { state: mine, how: 'opened' };
    }
    throw new CaseMoved();
  }

  async #begin(scope: TenantScope, opening: Opening): Promise<CaseState> {
    const { id, customerId } = opening;
    const event: CaseEvent = { type: 'opened', data: { ...opening, at: new Date(this.#deps.now()).toISOString() } };
    const state = foldCase([{ ...(event as unknown as NewEvent), sequence: 1 }]) as CaseState;
    await this.soon(scope, id, this.#deps.now() + RIGHT_MS);
    await this.wake(scope, state);
    if (customerId !== undefined) await this.#persons.add(scope, customerId, id);
    try {
      await this.#write(scope, id, [event], 0);
      return state;
    } catch (error) {
      // The same step on another node was first; or an erasure closed the place.
      const there = error instanceof CaseMoved ? await this.read(scope, id) : undefined;
      if (there) return there;
      // Erased: the place stays closed, and nothing names it that the erasure has already gone past.
      if (error instanceof CaseMoved && customerId !== undefined) await this.#persons.remove(scope, customerId, id);
      throw error;
    }
  }

  #unsaid(value: Pointer, ...ids: readonly (string | undefined)[]): string[] {
    return [...new Set([...(value.unsaid ?? []), ...ids.filter((id) => id !== undefined)])].slice(-CASE_BOUNDS.ended);
  }

  /** A case that ended is no longer the open one. It stays named until the customer has fetched its end. One that an erasure took off the pointer is not put back. */
  async #pointAway(scope: TenantScope, { id, opening: { key, customerId } }: CaseState): Promise<void> {
    const ttlMs = customerId === undefined ? CASE_BOUNDS.textUnknownMs : CASE_BOUNDS.textMs;
    await this.#repoint(scope, key, (value) => (value.open === id ? { value: { unsaid: this.#unsaid(value, id) }, ttlMs } : undefined));
  }

  /** Changes a pointer that is there. Nothing in it any more: it goes. */
  async #repoint(scope: TenantScope, key: string, change: (value: Pointer) => { readonly value: Pointer; readonly ttlMs?: number } | undefined): Promise<void> {
    const { kv } = this.#deps;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const { value, version } = await this.pointer(scope, key);
      const next = version === 0 ? undefined : change(value);
      if (!next) return;
      try {
        if (next.value.open === undefined && (next.value.unsaid ?? []).length === 0) await kv.delete(scope, OPEN_CASES, key, { ifVersion: version });
        else await kv.set(scope, OPEN_CASES, key, next.value as JsonObject, { ifVersion: version, ...(next.ttlMs === undefined ? {} : { ttlMs: next.ttlMs }) });
        return;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
  }

  /** The end of a case was told: it is no longer named. */
  async told(scope: TenantScope, { id, opening: { key, customerId } }: CaseState): Promise<void> {
    await this.#repoint(scope, key, (value) => {
      if (!(value.unsaid ?? []).includes(id)) return undefined;
      return { value: { ...value, unsaid: (value.unsaid ?? []).filter((one) => one !== id) }, ...(value.open === undefined ? { ttlMs: customerId === undefined ? CASE_BOUNDS.textUnknownMs : CASE_BOUNDS.textMs } : {}) };
    });
  }

  /**
   * What a job makes sure of, whoever stopped before: the document says what the stream says, the
   * pointer names an open case, and a case that lost its place to another, or whose person was
   * erased, is taken back. Of a case whose text was to go, what is still there of it goes. Answers
   * with the case, when it is still there.
   */
  async settle(scope: TenantScope, id: string): Promise<CaseState | undefined> {
    const { events, last } = await this.#events(scope, id);
    const state = foldCase(events);
    if (!state) {
      // An erasure that stopped before it had removed what it closed.
      if (events.length > 0) await this.#deps.events.trim(scope, caseStream(id), last + 1);
      await this.#deps.documents.delete(scope, CASES, id);
      return undefined;
    }
    const { opening } = state;
    if (state.phase === 'closed') {
      const from = events.findLastIndex(({ type }) => type === 'emptied');
      if (from > 0) await this.#deps.events.trim(scope, caseStream(id), events[from]?.sequence ?? 0);
      await this.#pointAway(scope, state);
      if (from >= 0) await this.told(scope, state);
    } else {
      const { value, version } = await this.pointer(scope, opening.key);
      if (value.open !== id) {
        const other = value.open === undefined ? undefined : await this.read(scope, value.open);
        const erased = opening.customerId !== undefined && opening.stamp !== undefined && !(await this.#holds(scope, opening.customerId, opening.stamp));
        if (erased || (other && other.phase !== 'closed')) return void (await this.#remove(scope, id, opening.customerId));
        await this.#deps.kv.set(scope, OPEN_CASES, opening.key, { open: id, unsaid: this.#unsaid(value, other?.id) }, { ifVersion: version });
      }
    }
    await this.project(scope, state);
    return state;
  }

  async #holds(scope: TenantScope, customerId: string, stamp: string): Promise<boolean> {
    try {
      await this.#deps.erasures?.holds(scope, customerId, stamp);
      return true;
    } catch (error) {
      if (isConflict(error)) return false;
      throw error;
    }
  }

  async rows(scope: TenantScope, query: DocumentQuery): Promise<{ readonly rows: readonly CaseRow[]; readonly cursor?: string }> {
    const { items, cursor } = await this.#deps.documents.query<JsonObject>(scope, CASES, query);
    return { rows: items.map(({ value }) => value as unknown as CaseRow), ...(cursor === undefined ? {} : { cursor }) };
  }

  /** Closes the stream, so that nobody can add to it, and removes everything in it. Whoever has the case finds that it is gone. */
  async #close(scope: TenantScope, id: string): Promise<boolean> {
    const { events } = this.#deps;
    for (let attempt = 1; ; attempt += 1) {
      const { last, firstRetained } = await events.bounds(scope, caseStream(id));
      if (last > 0 && firstRetained > last) return false;
      try {
        const end = await events.append(scope, caseStream(id), [{ type: 'erased', data: {} }], { expectedSequence: last });
        await events.trim(scope, caseStream(id), end + 1);
        return last > 0;
      } catch (error) {
        if (!isConflict(error) || attempt >= ATTEMPTS) throw error;
      }
    }
  }

  async #remove(scope: TenantScope, id: string, customerId: string | undefined): Promise<boolean> {
    const was = await this.#close(scope, id);
    await this.#deps.documents.delete(scope, CASES, id);
    if (customerId !== undefined) await this.#persons.remove(scope, customerId, id);
    return was;
  }

  async allOf(scope: TenantScope, customerId: string): Promise<readonly CaseState[]> {
    const found = await Promise.all((await this.#persons.names(scope, customerId)).map((id) => this.read(scope, id)));
    return found.filter((state) => state !== undefined);
  }

  /** Removes the cases of a person, whatever their state. */
  async erase(scope: TenantScope, customerId: string): Promise<number> {
    let erased = 0;
    for (const id of await this.#persons.names(scope, customerId)) if (await this.#remove(scope, id, customerId)) erased += 1;
    await this.#deps.kv.delete(scope, OPEN_CASES, this.keyOf(scope, customerId, ''));
    return erased;
  }

  /** Takes the text out of a case that ended long enough ago. What a list shows of it stays. That it is to go is written first; whoever looks at the case from then on sees to it. */
  async empty(scope: TenantScope, state: CaseState): Promise<void> {
    await this.#write(scope, state.id, [{ type: 'emptied', data: { row: JSON.parse(JSON.stringify(rowOf(state))) as JsonObject } }], state.sequence);
    await this.settle(scope, state.id);
  }

  /** Removes cases that ended before a time, whole. */
  async purge(scope: TenantScope, before: string): Promise<number> {
    let removed = 0;
    for (;;) {
      const { rows } = await this.rows(scope, { where: { state: 'closed' }, orderBy: { field: 'endedAt', direction: 'asc' }, limit: 100 });
      const old = rows.filter(({ endedAt }) => endedAt < before);
      for (const { id, customerId, key } of old) {
        await this.#repoint(scope, key, (value) => ((value.unsaid ?? []).includes(id) ? { value: { ...value, unsaid: (value.unsaid ?? []).filter((one) => one !== id) } } : undefined));
        await this.#remove(scope, id, customerId);
        removed += 1;
      }
      if (old.length < 100) return removed;
    }
  }
}
