/**
 * A ledger's stream as the writer, the verifier, the purge and the recovery see it: what can be
 * asked of it, and how its records are read back.
 */
import { ErrorCodes, PlatformError, type Digest, type NewEvent, type StoredEvent, type StreamBounds } from '@ameen/kernel';
import { storedRecord, type LedgerRecord } from './format.js';
import type { TurnClaim } from './turns.js';

/**
 * The last checkpoint record a ledger is known to have had, kept beside the stream: its sequence
 * and its hash. A ledger that ends below it, or holds another record there, was cut or rewritten.
 */
export interface Witness {
  readonly sequence: number;
  readonly hash: Digest;
  /** The last recovery of this ledger: the sequence of its signed record. A process that saw an end from before it looks there. */
  readonly recovery?: number;
}

/** Where a chain ends. */
export interface Position {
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
  /**
   * Puts the checkpoint of a recovery in the place of whatever is there, readable or not, also when
   * that was further on. Only a recovery calls it: for everyone else a witness never goes back.
   */
  resetWitness(witness: Witness & { readonly recovery: number }): Promise<void>;
  /** Lets writers on several nodes take turns. Absent: only the retries of `write`. */
  readonly turn?: TurnClaim;
}

export interface Target {
  readonly ledger: string;
  readonly log: ChainLog;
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
