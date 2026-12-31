/**
 * Where runs are kept, and who holds one. A run is written over the version that was read, so
 * whoever lost it cannot add to it. Before it is left in a state from which only time or somebody
 * else brings it on, the job that looks at it again is in the queue: no run is forgotten, and no
 * timer is held in memory.
 */
import { ErrorCodes, canonicalJson, createPersonIndex, isPlatformError, type CryptoRegistry, type DocumentQuery, type DocumentStore, type ErasurePort, type JobQueue, type JsonObject, type KeyValueStore, type PersonIndex, type TenantScope } from '@ameen/kernel';
import { BOUNDS, type RunRecord } from './types.js';
import { RunFault, fitsRun } from './values.js';

/** The collection the runs are in, and the queue of the jobs that look at them. */
export const RUNS = 'runtime.runs';
export const PERSON_RUNS = 'runtime.person_runs';
/** Those of a person that go on, or have something to say that was not said. */
export const PERSON_OPEN_RUNS = 'runtime.person_open_runs';

/** Another holds the run now, or it was erased. Nothing more is done for it here. */
export class RunLost extends Error {
  constructor() {
    super('the run is held by another, or gone');
    this.name = 'RunLost';
  }
}

export interface Held {
  readonly record: RunRecord;
  readonly version: number;
  /** From the `ErasurePort`, since the run was taken. */
  readonly stamp?: string;
}

export interface RunStoreDeps {
  readonly documents: DocumentStore;
  readonly jobs: Pick<JobQueue, 'enqueue'>;
  readonly kv: KeyValueStore;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
  readonly holder: string;
  readonly leaseMs: number;
  readonly erasures?: ErasurePort;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

export class RunStore {
  readonly #deps: RunStoreDeps;
  readonly #all: PersonIndex;
  readonly #open: PersonIndex;

  constructor(deps: RunStoreDeps) {
    this.#deps = deps;
    this.#all = createPersonIndex(deps.kv, deps.crypto, PERSON_RUNS);
    this.#open = createPersonIndex(deps.kv, deps.crypto, PERSON_OPEN_RUNS);
  }

  /** A job that looks at the run at a time. More than one does no harm. */
  async look(scope: TenantScope, runId: string, at: number): Promise<void> {
    // Without a key against doubles: the job that runs now would be taken for the one that is asked for.
    await this.#deps.jobs.enqueue(scope, { queue: RUNS, payload: { runId, at }, runAt: new Date(at).toISOString() });
  }

  async read(scope: TenantScope, runId: string): Promise<Held | undefined> {
    const found = await this.#deps.documents.get<JsonObject>(scope, RUNS, runId);
    return found && { record: found.value as unknown as RunRecord, version: found.version };
  }

  async list(scope: TenantScope, query: DocumentQuery): Promise<{ readonly records: readonly RunRecord[]; readonly cursor?: string }> {
    const { items, cursor } = await this.#deps.documents.query<JsonObject>(scope, RUNS, query);
    return { records: items.map(({ value }) => value as unknown as RunRecord), ...(cursor === undefined ? {} : { cursor }) };
  }

  async #put(scope: TenantScope, record: RunRecord, version: number): Promise<number> {
    // The end of a run is always written: it holds no value any more, and what is said once more.
    if (record.waitsFor !== 'ended' && canonicalJson(record as unknown as JsonObject).length > BOUNDS.runChars) throw new RunFault('too_large');
    try {
      return (await this.#deps.documents.put(scope, RUNS, record.id, record as unknown as JsonObject, { ifVersion: version })).version;
    } catch (error) {
      throw isConflict(error) ? new RunLost() : error;
    }
  }

  /** Whoever holds a run may stop at any moment, so no time to wait until stands in it meanwhile. */
  #leased({ lookAt: _before, ...record }: RunRecord, taken: boolean): RunRecord {
    const until = this.#deps.now() + this.#deps.leaseMs;
    const job = taken ? until : record.lease?.job;
    return { ...record, lease: { holder: this.#deps.holder, until, ...(job === undefined ? {} : { job }) } };
  }

  /** Keeps a new run and holds it. The person is noted first, so that nothing is kept that a request about their data does not find. */
  async create(scope: TenantScope, fresh: RunRecord, stamp: string | undefined): Promise<Held> {
    if (!fitsRun(fresh.flow)) throw new RunFault('too_large');
    const record = this.#leased(fresh, true);
    const { id, customerId } = record;
    await this.look(scope, id, record.lease?.until ?? 0);
    await this.#all.add(scope, customerId, id);
    await this.#open.add(scope, customerId, id);
    const version = await this.#put(scope, record, 0);
    if (stamp !== undefined) {
      await this.#deps.erasures?.holds(scope, customerId, stamp).catch(async (error: unknown) => {
        await this.#deps.documents.delete(scope, RUNS, id).catch(() => false);
        await this.#forget(scope, record).catch(() => undefined);
        throw error;
      });
    }
    return { record, version, ...(stamp === undefined ? {} : { stamp }) };
  }

  /** Takes a run nobody holds. `undefined` when another got it, or holds it still. Rejects while the person is being erased. */
  async take(scope: TenantScope, { record, version }: Held): Promise<Held | undefined> {
    if (record.lease && record.lease.until > this.#deps.now()) return undefined;
    const stamp = await this.#deps.erasures?.stamp(scope, record.customerId);
    const taken = this.#leased(record, true);
    await this.look(scope, record.id, taken.lease?.until ?? 0);
    try {
      return { record: taken, version: await this.#put(scope, taken, version), ...(stamp === undefined ? {} : { stamp }) };
    } catch (error) {
      if (error instanceof RunLost) return undefined;
      throw error;
    }
  }

  /** Writes the next state and goes on holding the run. */
  async save(scope: TenantScope, held: Held, record: RunRecord): Promise<Held> {
    const next = this.#leased(record, false);
    return { ...held, record: next, version: await this.#put(scope, next, held.version) };
  }

  /** Writes the state the run is left in, and holds it no longer. `again`: when to look at it before its own time is over. */
  async leave(scope: TenantScope, held: Held, record: RunRecord, again?: number): Promise<Held> {
    const { lease: _given, lookAt: _before, ...state } = record;
    const ended = state.waitsFor === 'ended';
    // The time stands in the run too, so that a job that comes earlier does nothing: otherwise each look would leave two more behind.
    const lookAt = Math.min(state.wait?.until ?? Infinity, again ?? Infinity, state.wait || again !== undefined ? Infinity : this.#deps.now());
    if (!ended) await this.look(scope, state.id, lookAt);
    const rest: RunRecord = ended ? state : { ...state, lookAt };
    const left = { ...held, record: rest, version: await this.#put(scope, rest, held.version) };
    // Should this fail, the next look at what is open finds that it is not.
    if (ended && rest.said.length === 0) await this.#open.remove(scope, rest.customerId, rest.id).catch(() => undefined);
    return left;
  }

  /** Writes something beside the steps of a run: an answer of staff, an event, or that something was told. The lease stays whose it is. */
  async note(scope: TenantScope, held: Held, record: RunRecord): Promise<Held> {
    return { ...held, record, version: await this.#put(scope, record, held.version) };
  }

  /** Takes away what was said. A run somebody steps is left as it is: then it is said once more. */
  async told(scope: TenantScope, runId: string, lines: readonly string[]): Promise<void> {
    if (lines.length === 0) return;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const held = await this.read(scope, runId);
      if (!held || (held.record.lease && held.record.lease.until > this.#deps.now())) return;
      const said = [...held.record.said];
      for (const line of lines) {
        const at = said.indexOf(line);
        if (at >= 0) said.splice(at, 1);
      }
      try {
        if (said.length < held.record.said.length) await this.note(scope, held, { ...held.record, said });
        if (said.length === 0 && held.record.waitsFor === 'ended') await this.#open.remove(scope, held.record.customerId, runId);
        return;
      } catch (error) {
        if (!(error instanceof RunLost)) throw error;
      }
    }
  }

  /** The runs of a customer that go on, or ended with something still to be said. */
  async openOf(scope: TenantScope, customerId: string): Promise<readonly Held[]> {
    const found: Held[] = [];
    for (const id of await this.#open.names(scope, customerId)) {
      const held = await this.read(scope, id);
      if (held && held.record.customerId === customerId && (held.record.waitsFor !== 'ended' || held.record.said.length > 0)) found.push(held);
      // Not there at all: it may be about to be written. Ended and told: nothing of it is left to say.
      else if (held) await this.#open.remove(scope, customerId, id).catch(() => undefined);
    }
    return found.sort((a, b) => (a.record.startedAt < b.record.startedAt ? -1 : 1));
  }

  async allOf(scope: TenantScope, customerId: string): Promise<readonly RunRecord[]> {
    const found = await Promise.all((await this.#all.names(scope, customerId)).map((id) => this.read(scope, id)));
    return found.flatMap((held) => (held ? [held.record] : []));
  }

  async #forget(scope: TenantScope, { customerId, id }: Pick<RunRecord, 'customerId' | 'id'>): Promise<void> {
    await this.#open.remove(scope, customerId, id);
    await this.#all.remove(scope, customerId, id);
  }

  /** Removes the runs of a person, whatever they wait for. Whoever steps one finds that it is gone at the next write. */
  async erase(scope: TenantScope, customerId: string): Promise<number> {
    let erased = 0;
    for (const id of await this.#all.names(scope, customerId)) {
      if (await this.#deps.documents.delete(scope, RUNS, id)) erased += 1;
      await this.#forget(scope, { customerId, id });
    }
    return erased;
  }

  /** Removes runs that ended before a time. */
  async purge(scope: TenantScope, before: string): Promise<number> {
    let removed = 0;
    for (;;) {
      const { items } = await this.#deps.documents.query<JsonObject>(scope, RUNS, { where: { waitsFor: 'ended' }, orderBy: { field: 'endedAt', direction: 'asc' }, limit: 100 });
      const old = items.map(({ value, version }) => ({ record: value as unknown as RunRecord, version })).filter(({ record }) => record.endedAt < before);
      for (const { record, version } of old) {
        // The run first: an index that points to nothing does no harm, and a run no index names could not be erased. One that somebody wrote to meanwhile stays, and stays named.
        if (!(await this.#deps.documents.delete(scope, RUNS, record.id, { ifVersion: version }).catch((error: unknown) => (isConflict(error) ? false : Promise.reject(error))))) continue;
        removed += 1;
        await this.#forget(scope, record);
      }
      if (old.length < 100) return removed;
    }
  }
}
