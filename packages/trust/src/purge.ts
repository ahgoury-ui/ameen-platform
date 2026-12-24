/**
 * Retention purge of a ledger. Old records are removed from the front, never from the middle or
 * the end. Before anything is removed, the chain receives a signed statement of the last record
 * removed and its hash, and a checkpoint. A verifier accepts a ledger that does not start at
 * record 1 only when it holds such a statement for exactly the records that are gone.
 */
import { ErrorCodes, PlatformError, type CryptoRegistry, type Digest, type IsoTimestamp, type JsonObject } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Step, type Target } from './chain.js';
import { isHashAlgorithm, purgeMessage, recordDigest, sameDigest, type LedgerRecord, type PurgeStatement } from './format.js';
import type { LedgerSigner } from './signer.js';

export interface LedgerPurgeResult {
  /** How many records were removed. */
  readonly removed: number;
  /** The last record removed; 0 when nothing was old enough. */
  readonly through: number;
}

export interface PurgeDeps {
  readonly writer: ChainWriter;
  readonly signer: LedgerSigner;
  readonly crypto: CryptoRegistry;
  readonly now: () => IsoTimestamp;
}

interface Cut {
  readonly through: number;
  readonly anchor: Digest;
  readonly receiptIds: readonly string[];
}

const PAGE = 500;

function damaged(sequence: number): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the ledger does not verify at record ${sequence}; nothing was purged, so that the damage stays visible`);
}

/**
 * The longest run of records from the front that were all written before `cutoff`. Every record
 * passed is checked against its hash and its predecessor: a purge must not carry damage away.
 */
async function findCut({ ledger, log }: Target, crypto: CryptoRegistry, cutoff: number): Promise<Cut | undefined> {
  const { last, firstRetained } = await log.bounds();
  const receiptIds: string[] = [];
  let before: LedgerRecord | undefined;
  let after = firstRetained - 1;
  scan: while (after < last) {
    const records = await readRecords(log, after, Math.min(PAGE, last - after));
    if (records.length === 0) break;
    for (const record of records) {
      const whole = record.ledger === ledger && record.sequence === after + 1 && isHashAlgorithm(record.hash.alg) && sameDigest(recordDigest(crypto, record.hash.alg, record), record.hash);
      if (!whole || (before && !sameDigest(before.hash, record.previous))) throw damaged(record.sequence);
      const writtenAt = Date.parse(record.recordedAt);
      if (!(writtenAt < cutoff)) break scan;
      if (record.kind === 'receipt' && typeof record.body['id'] === 'string') receiptIds.push(record.body['id']);
      before = record;
      after = record.sequence;
    }
  }
  return before && { through: before.sequence, anchor: before.hash, receiptIds };
}

export async function purgeChain(deps: PurgeDeps, target: Target, cutoff: number, reason: string): Promise<LedgerPurgeResult & { readonly receiptIds: readonly string[] }> {
  const { writer, signer, crypto, now } = deps;
  const { ledger, log } = target;
  return writer.exclusive(ledger, async () => {
    const cut = await findCut(target, crypto, cutoff);
    if (!cut) return { removed: 0, through: 0, receiptIds: [] };
    const statement: PurgeStatement = { ledger, through: cut.through, anchor: cut.anchor, reason, purgedAt: now() };
    const signature = await signer.sign(purgeMessage(statement));
    const purge: Step = () => ({ kind: 'purge', body: { statement, signature } as unknown as JsonObject });
    // The statement and the checkpoint that signs for it are stored together, and only then is anything removed.
    const [, checkpoint] = await writer.write(target, [purge, writer.checkpointStep(ledger)]);
    if (checkpoint) await log.writeWitness({ sequence: checkpoint.sequence, hash: checkpoint.hash });
    const removed = await log.trim(cut.through + 1);
    return { removed, through: cut.through, receiptIds: cut.receiptIds };
  });
}
