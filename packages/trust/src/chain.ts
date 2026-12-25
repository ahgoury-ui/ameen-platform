/**
 * Writing a hash chain onto an event stream. One stream holds one ledger; the stream's sequence
 * is the record's sequence. Two writers never fork a chain: every append names the sequence it
 * continues from, the store refuses all but one, and the others link again from the new end.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  isPlatformError,
  isoTimestamp,
  type Clock,
  type CryptoRegistry,
  type Digest,
  type HashAlgorithm,
  type JsonObject,
  type NewEvent,
  type StoredEvent,
  type StreamBounds,
} from '@ameen/kernel';
import {
  checkpointMessage,
  genesisDigest,
  isHashAlgorithm,
  recordDigest,
  sameDigest,
  storedRecord,
  type CheckpointStatement,
  type LedgerRecord,
  type RecordKind,
  type UnhashedRecord,
} from './format.js';
import type { LedgerSigner } from './signer.js';
import { LOOK_EVERY, Turn, type TurnClaim } from './turns.js';

/**
 * The last checkpoint record a ledger is known to have had, kept beside the stream: its sequence
 * and its hash. A ledger that ends below it, or holds another record there, was cut or rewritten.
 */
export interface Witness {
  readonly sequence: number;
  readonly hash: Digest;
}

/** One ledger's stream, already bound to its tenant scope or to the platform scope. */
export interface ChainLog {
  append(events: readonly NewEvent[], expectedSequence: number): Promise<number>;
  read(afterSequence: number, limit: number): Promise<readonly StoredEvent[]>;
  bounds(): Promise<StreamBounds>;
  trim(beforeSequence: number): Promise<number>;
  /** Rejects with `integrity_failed` when something is stored there that is not a witness. */
  readWitness(): Promise<Witness | undefined>;
  /** Remembers a later checkpoint. It never replaces a witness by an earlier one, whoever writes last. */
  raiseWitness(witness: Witness): Promise<void>;
  /** Lets writers on several nodes take turns. Absent: only the retries of `write`. */
  readonly turn?: TurnClaim;
}

export interface Target {
  readonly ledger: string;
  readonly log: ChainLog;
}

/** Where a chain ends. */
export interface Position {
  readonly sequence: number;
  readonly hash: Digest;
}

interface Head extends Position {
  readonly kind: RecordKind | 'genesis';
  /** Records since the last checkpoint record, itself not counted. */
  readonly sinceCheckpoint: number;
}

export interface Draft {
  readonly kind: RecordKind;
  readonly body: JsonObject;
}

/** Makes the next record's content from the position it will follow. It may run again when another writer got in first. */
export type Step = (after: Position) => Draft | Promise<Draft>;

export interface ChainSettings {
  readonly crypto: CryptoRegistry;
  readonly clock: Clock;
  readonly signer: LedgerSigner;
  readonly hashAlgorithm: HashAlgorithm;
  /** A checkpoint is written once this many records follow the last one. 0: only on request. */
  readonly checkpointEvery: number;
  /** No record is added that would be further than this from the last checkpoint. 0: no limit. */
  readonly maxUnsigned: number;
  /** Told when a checkpoint that was due could not be written. */
  readonly onCheckpointFailure: (ledger: string, error: unknown) => void;
  /** Told when a ledger was refused because what is stored is not what was written. Nothing is written to that ledger. */
  readonly onIntegrityFailure: (ledger: string, error: PlatformError) => void | Promise<void>;
  /** Waits before attempt number `attempt` (1 and up) of an append that lost to another writer. */
  readonly pause: (attempt: number) => Promise<void>;
}

/** Set while a reporter of integrity failures runs, and in everything it starts. */
const reporting = new AsyncLocalStorage<true>();

const MAX_ATTEMPTS = 12;

function damaged(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, `${detail}; nothing is written to a ledger in this state, so that the damage stays visible`);
}

/**
 * The bounds of a stream and its witness, read so that they belong together. The witness is read
 * first, because a writer stores the record before the witness; and when a purge by another writer
 * moved the start past the witness in between, both are read again.
 */
export async function snapshot(log: ChainLog): Promise<{ readonly bounds: StreamBounds; readonly witness: Witness | undefined }> {
  for (let attempt = 0; ; attempt += 1) {
    const witness = await log.readWitness();
    const bounds = await log.bounds();
    if (!witness || witness.sequence >= bounds.firstRetained || attempt >= 2) return { bounds, witness };
  }
}

/** The record an event holds. An event that is not the record of its own sequence is damage. */
export function recordOf(event: StoredEvent): LedgerRecord {
  const record = storedRecord(event.data);
  if (record.sequence !== event.sequence) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the stored ledger is damaged: a record is not at its own sequence');
  return record;
}

export async function readRecords(log: ChainLog, afterSequence: number, limit: number): Promise<LedgerRecord[]> {
  return (await log.read(afterSequence, limit)).map(recordOf);
}

export class ChainWriter {
  readonly #settings: ChainSettings;
  readonly #heads = new Map<string, Head>();
  /** The furthest end of each ledger this process has seen. Kept when a cached head is dropped: a ledger never ends before it. */
  readonly #seen = new Map<string, Position>();
  readonly #queues = new Map<string, Promise<unknown>>();
  /** Appends in a row that no other writer got in between, per ledger. */
  readonly #streaks = new Map<string, number>();
  #unreported = 0;

  constructor(settings: ChainSettings) {
    this.#settings = settings;
  }

  /** Runs `work` when no other work for this ledger is running in this process. Not re-entrant. */
  exclusive<T>(ledger: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(ledger) ?? Promise.resolve();
    const run = before.then(work, work);
    const settled = run.catch(() => undefined);
    this.#queues.set(ledger, settled);
    void settled.then(() => {
      if (this.#queues.get(ledger) === settled) this.#queues.delete(ledger);
    });
    return run;
  }

  /**
   * Hands a refusal for damage to whoever watches for it. The reporter is called once the work
   * that holds this ledger has let go of it, and nobody waits for it: it may itself append to a
   * ledger, be slow, fail or never answer. A refusal the reporter runs into in its own work goes
   * back to it as a rejection and is not reported to it again, so reporting ends.
   */
  report(ledger: string, error: unknown): void {
    if (!isPlatformError(error) || error.code !== ErrorCodes.INTEGRITY_FAILED || reporting.getStore()) return;
    const released = this.#queues.get(ledger) ?? Promise.resolve();
    const tell = (): Promise<void> => reporting.run(true, async () => void (await this.#settings.onIntegrityFailure(ledger, error)));
    // The caller still gets the refusal itself, whatever the reporter does. A reporter that fails is counted.
    void released.then(tell).catch(() => void (this.#unreported += 1));
  }

  /** How many refusals for damage the reporter threw on or rejected, since this process started. */
  get unreported(): number {
    return this.#unreported;
  }

  /** Throws unless the record at `position` is still the one that was there. A record that a purge removed is not looked for. */
  async #still(log: ChainLog, tail: readonly LedgerRecord[], firstRetained: number, position: Position | undefined, what: 'checkpoint' | 'end'): Promise<void> {
    if (!position || position.sequence === 0) return;
    if (position.sequence < firstRetained) {
      if (what === 'checkpoint') throw damaged(`the last remembered checkpoint, record ${position.sequence}, is gone from the front of the stored ledger`);
      return;
    }
    const record = tail.find((candidate) => candidate.sequence === position.sequence) ?? (await readRecords(log, position.sequence - 1, 1))[0];
    const { crypto } = this.#settings;
    const same = record?.sequence === position.sequence && isHashAlgorithm(record.hash.alg) && sameDigest(recordDigest(crypto, record.hash.alg, record), position.hash);
    if (!same || (what === 'checkpoint' && record.kind !== 'checkpoint')) {
      throw damaged(`record ${position.sequence} of the stored ledger is not the ${what === 'checkpoint' ? 'checkpoint that was remembered' : 'record this process wrote or read there'}`);
    }
  }

  /**
   * The end of the stored chain, checked. What looks like damage is looked at once more when the
   * start of the stream moved meanwhile: a purge by another process removes records between two reads.
   */
  async #loadHead(target: Target): Promise<Head> {
    for (let attempt = 0; ; attempt += 1) {
      const taken = await snapshot(target.log);
      try {
        return await this.#checkedHead(target, taken);
      } catch (error) {
        const moved = (await target.log.bounds()).firstRetained !== taken.bounds.firstRetained;
        if (!moved || attempt >= 2 || !isPlatformError(error) || error.code !== ErrorCodes.INTEGRITY_FAILED) throw error;
      }
    }
  }

  async #checkedHead({ ledger, log }: Target, { bounds, witness }: Awaited<ReturnType<typeof snapshot>>): Promise<Head> {
    const { crypto, hashAlgorithm, checkpointEvery, maxUnsigned } = this.#settings;
    const { last, firstRetained } = bounds;
    const seen = this.#seen.get(ledger);
    const reached = Math.max(witness?.sequence ?? 0, seen?.sequence ?? 0);
    if (last < reached) throw damaged(`the stored ledger ends at record ${last}, but it reached record ${reached}`);
    if (last === 0) return { sequence: 0, hash: genesisDigest(crypto, hashAlgorithm, ledger), kind: 'genesis', sinceCheckpoint: 0 };
    // Both settings are at most 1000, so one read reaches back to the last checkpoint that matters.
    const from = Math.max(firstRetained - 1, last - Math.max(checkpointEvery, maxUnsigned, 1), 0);
    const tail = await readRecords(log, from, last - from);
    const head = tail.at(-1);
    if (!head || head.sequence !== last) throw damaged('the end of the stored ledger is missing');
    // A chain is never continued from an end that does not match its own hash.
    if (head.ledger !== ledger || !isHashAlgorithm(head.hash.alg) || !sameDigest(recordDigest(crypto, head.hash.alg, head), head.hash)) {
      throw damaged('the end of the stored ledger does not match its hash');
    }
    await this.#still(log, tail, firstRetained, witness, 'checkpoint');
    await this.#still(log, tail, firstRetained, seen, 'end');
    const checkpoint = tail.findLast((record) => record.kind === 'checkpoint');
    return { sequence: last, hash: head.hash, kind: head.kind, sinceCheckpoint: checkpoint ? last - checkpoint.sequence : tail.length };
  }

  #remember(ledger: string, head: Head): Head {
    this.#heads.set(ledger, head);
    if (head.sequence >= (this.#seen.get(ledger)?.sequence ?? 0)) this.#seen.set(ledger, { sequence: head.sequence, hash: head.hash });
    return head;
  }

  /** The end of the chain as this process knows it, read from the store when it does not. Call inside `exclusive`. */
  async head(target: Target): Promise<Head> {
    const known = this.#heads.get(target.ledger);
    if (known) return known;
    try {
      return this.#remember(target.ledger, await this.#loadHead(target));
    } catch (error) {
      this.report(target.ledger, error);
      throw error;
    }
  }

  /** The end of the chain as the store has it now, checked against what this process believed. Call inside `exclusive`. */
  async currentHead(target: Target): Promise<Head> {
    this.#heads.delete(target.ledger);
    return this.head(target);
  }

  /** Links the records the steps make after `head`. With `forced`, a checkpoint comes first, and nothing is made when it cannot be signed. */
  async #link(ledger: string, head: Head, steps: readonly Step[], forced: boolean): Promise<LedgerRecord[]> {
    const { crypto, clock, hashAlgorithm, maxUnsigned, onCheckpointFailure } = this.#settings;
    const records: LedgerRecord[] = [];
    let after: Position = head;
    for (const step of forced ? [this.checkpointStep(ledger), ...steps] : steps) {
      let draft: Draft;
      try {
        draft = await step(after);
      } catch (error) {
        if (!forced || records.length > 0) throw error;
        onCheckpointFailure(ledger, error);
        const detail = `the ledger holds ${head.sinceCheckpoint} records that no checkpoint signs for, the limit is ${maxUnsigned}, and a checkpoint cannot be written`;
        throw new PlatformError(ErrorCodes.UNAVAILABLE, `${detail}; nothing is recorded until one can`, { cause: error });
      }
      const unhashed: UnhashedRecord = {
        ledger,
        sequence: after.sequence + 1,
        previous: after.hash,
        recordedAt: isoTimestamp(clock),
        kind: draft.kind,
        // Through canonical JSON, so that what is stored is plain data and exactly what was hashed.
        body: JSON.parse(canonicalJson(draft.body)) as JsonObject,
      };
      const record = { ...unhashed, hash: recordDigest(crypto, hashAlgorithm, unhashed) };
      records.push(record);
      after = record;
    }
    return records;
  }

  /**
   * Appends the records the steps make, all or none, after the current end. Call inside `exclusive`.
   * With `guard`, records that would lie further from the last checkpoint than the limit allows are
   * preceded by a checkpoint, in the same append; when the signer cannot make one, nothing is written.
   */
  async write(target: Target, steps: readonly Step[], options: { readonly guard?: boolean } = {}): Promise<LedgerRecord[]> {
    const turn = new Turn(target.log.turn, this.#settings.pause);
    const streak = (this.#streaks.get(target.ledger) ?? 0) + 1;
    if (streak % LOOK_EVERY === 0) await turn.makeWay();
    this.#streaks.set(target.ledger, streak);
    try {
      return await this.#attempt(target, steps, options.guard === true, turn);
    } finally {
      await turn.over();
    }
  }

  async #attempt(target: Target, steps: readonly Step[], guard: boolean, turn: Turn): Promise<LedgerRecord[]> {
    const { ledger, log } = target;
    const { maxUnsigned, onCheckpointFailure, pause } = this.#settings;
    for (let attempt = 0; attempt < turn.attempts(MAX_ATTEMPTS); attempt += 1) {
      // Writers that collide do not all come back at the same moment.
      if (attempt > 0) await pause(attempt);
      const head = await this.head(target);
      const forced = guard && maxUnsigned > 0 && head.sinceCheckpoint + steps.length > maxUnsigned;
      const records = await this.#link(ledger, head, steps, forced);
      const end = records.at(-1);
      if (!end) return [];
      try {
        const last = await log.append(records.map((record) => ({ type: `ledger.${record.kind}`, data: record as unknown as JsonObject })), head.sequence);
        if (last !== end.sequence) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the store assigned another sequence than the one the records carry');
      } catch (error) {
        // Whatever happened, what this process believed about the end is no longer safe to build on.
        this.#heads.delete(ledger);
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
        this.#streaks.delete(ledger);
        await turn.lost();
        continue;
      }
      const lastCheckpoint = records.findLast((record) => record.kind === 'checkpoint');
      const sinceCheckpoint = lastCheckpoint ? end.sequence - lastCheckpoint.sequence : head.sinceCheckpoint + records.length;
      this.#remember(ledger, { sequence: end.sequence, hash: end.hash, kind: end.kind, sinceCheckpoint });
      if (!forced) return records;
      const [checkpoint, ...written] = records as [LedgerRecord, ...LedgerRecord[]];
      await log.raiseWitness({ sequence: checkpoint.sequence, hash: checkpoint.hash }).catch((error: unknown) => onCheckpointFailure(ledger, error));
      return written;
    }
    throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the ledger is busy: other writers kept getting in first');
  }

  /** The step that signs for everything before it. */
  checkpointStep(ledger: string): Step {
    const { signer, clock } = this.#settings;
    return async (after) => {
      const statement: CheckpointStatement = { ledger, sequence: after.sequence, hash: after.hash, createdAt: isoTimestamp(clock) };
      const signature = await signer.sign(checkpointMessage(statement));
      return { kind: 'checkpoint', body: { statement, signature } as unknown as JsonObject };
    };
  }

  /** Writes a checkpoint and remembers it beside the stream. Call inside `exclusive`. */
  async checkpoint(target: Target): Promise<LedgerRecord> {
    const [record] = await this.write(target, [this.checkpointStep(target.ledger)]);
    if (!record) throw new PlatformError(ErrorCodes.INTERNAL, 'no checkpoint was written');
    await target.log.raiseWitness({ sequence: record.sequence, hash: record.hash });
    return record;
  }

  /**
   * Appends and, when one is due, adds a checkpoint. A due checkpoint that fails is reported and
   * does not undo the append; once the limit of unsigned records is reached, appends are refused.
   */
  append(target: Target, steps: readonly Step[]): Promise<LedgerRecord[]> {
    return this.exclusive(target.ledger, async () => {
      const records = await this.write(target, steps, { guard: true });
      const { checkpointEvery, onCheckpointFailure } = this.#settings;
      const head = this.#heads.get(target.ledger);
      if (checkpointEvery > 0 && head && head.sinceCheckpoint >= checkpointEvery) {
        await this.checkpoint(target).catch((error: unknown) => onCheckpointFailure(target.ledger, error));
      }
      return records;
    });
  }
}
