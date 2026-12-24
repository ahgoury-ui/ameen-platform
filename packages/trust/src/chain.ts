/**
 * Writing a hash chain onto an event stream. One stream holds one ledger; the stream's sequence
 * is the record's sequence. Two writers never fork a chain: every append names the sequence it
 * continues from, the store refuses all but one, and the others link again from the new end.
 */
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

/** The last checkpoint a ledger is known to have had, kept beside the stream: an end below it is a truncation. */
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
  readWitness(): Promise<Witness | undefined>;
  writeWitness(witness: Witness): Promise<void>;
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
  /** Told when a checkpoint that was due could not be written; the record it followed is stored all the same. */
  readonly onCheckpointFailure: (ledger: string, error: unknown) => void;
}

const MAX_ATTEMPTS = 12;
const MAX_TAIL = 1000;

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
  readonly #queues = new Map<string, Promise<unknown>>();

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

  async #loadHead({ ledger, log }: Target): Promise<Head> {
    const { crypto, hashAlgorithm, checkpointEvery } = this.#settings;
    const { last, firstRetained } = await log.bounds();
    if (last === 0) return { sequence: 0, hash: genesisDigest(crypto, hashAlgorithm, ledger), kind: 'genesis', sinceCheckpoint: 0 };
    const from = Math.max(firstRetained - 1, last - Math.min(Math.max(checkpointEvery, 1), MAX_TAIL), 0);
    const tail = await readRecords(log, from, last - from);
    const head = tail.at(-1);
    if (!head || head.sequence !== last) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the end of the stored ledger is missing');
    // A chain is never continued from an end that does not match its own hash.
    if (head.ledger !== ledger || !isHashAlgorithm(head.hash.alg) || !sameDigest(recordDigest(crypto, head.hash.alg, head), head.hash)) {
      throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the end of the stored ledger does not match its hash');
    }
    const checkpoint = tail.findLast((record) => record.kind === 'checkpoint');
    return { sequence: last, hash: head.hash, kind: head.kind, sinceCheckpoint: checkpoint ? last - checkpoint.sequence : tail.length };
  }

  /** The end of the chain as this process knows it, read from the store when it does not. Call inside `exclusive`. */
  async head(target: Target): Promise<Head> {
    const known = this.#heads.get(target.ledger) ?? (await this.#loadHead(target));
    this.#heads.set(target.ledger, known);
    return known;
  }

  /** The end of the chain as the store has it now, whatever this process believed. Call inside `exclusive`. */
  async currentHead(target: Target): Promise<Head> {
    this.#heads.delete(target.ledger);
    return this.head(target);
  }

  async #link(ledger: string, head: Head, steps: readonly Step[]): Promise<LedgerRecord[]> {
    const { crypto, clock, hashAlgorithm } = this.#settings;
    const records: LedgerRecord[] = [];
    let after: Position = head;
    for (const step of steps) {
      const { kind, body } = await step(after);
      const unhashed: UnhashedRecord = {
        ledger,
        sequence: after.sequence + 1,
        previous: after.hash,
        recordedAt: isoTimestamp(clock),
        kind,
        // Through canonical JSON, so that what is stored is plain data and exactly what was hashed.
        body: JSON.parse(canonicalJson(body)) as JsonObject,
      };
      const record = { ...unhashed, hash: recordDigest(crypto, hashAlgorithm, unhashed) };
      records.push(record);
      after = record;
    }
    return records;
  }

  /** Appends the records the steps make, all or none, after the current end. Call inside `exclusive`. */
  async write(target: Target, steps: readonly Step[]): Promise<LedgerRecord[]> {
    const { ledger, log } = target;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const head = await this.head(target);
      const records = await this.#link(ledger, head, steps);
      const end = records.at(-1);
      if (!end) return [];
      try {
        const last = await log.append(records.map((record) => ({ type: `ledger.${record.kind}`, data: record as unknown as JsonObject })), head.sequence);
        if (last !== end.sequence) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the store assigned another sequence than the one the records carry');
      } catch (error) {
        // Whatever happened, what this process believed about the end is no longer safe to build on.
        this.#heads.delete(ledger);
        if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) continue;
        throw error;
      }
      const lastCheckpoint = records.findLast((record) => record.kind === 'checkpoint');
      const sinceCheckpoint = lastCheckpoint ? end.sequence - lastCheckpoint.sequence : head.sinceCheckpoint + records.length;
      this.#heads.set(ledger, { sequence: end.sequence, hash: end.hash, kind: end.kind, sinceCheckpoint });
      return records;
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
    await target.log.writeWitness({ sequence: record.sequence, hash: record.hash });
    return record;
  }

  /** Appends and, when one is due, adds a checkpoint. A checkpoint that fails does not undo the append. */
  append(target: Target, steps: readonly Step[]): Promise<LedgerRecord[]> {
    return this.exclusive(target.ledger, async () => {
      const records = await this.write(target, steps);
      const { checkpointEvery, onCheckpointFailure } = this.#settings;
      const head = this.#heads.get(target.ledger);
      if (checkpointEvery > 0 && head && head.sinceCheckpoint >= checkpointEvery) {
        await this.checkpoint(target).catch((error: unknown) => onCheckpointFailure(target.ledger, error));
      }
      return records;
    });
  }
}
