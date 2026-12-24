/**
 * Retention purge of a ledger. Old records are removed from the front, never from the middle or
 * the end. A ledger is purged only when all of it verifies: a purge must not carry damage away and
 * sign for what is left. Before anything is removed, the chain receives a signed statement of the
 * last record removed and its hash, and a checkpoint. A verifier accepts a ledger that does not
 * start at record 1 only when it holds such a statement for exactly the records that are gone.
 */
import { ErrorCodes, PlatformError, type Digest, type IsoTimestamp, type JsonObject } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Step, type Target } from './chain.js';
import { purgeMessage, type LedgerRecord, type PurgeStatement } from './format.js';
import type { LedgerSigner } from './signer.js';
import type { LedgerVerification } from './verify.js';

export interface LedgerPurgeResult {
  /** How many records were removed. */
  readonly removed: number;
  /** The last record removed; 0 when nothing was old enough. */
  readonly through: number;
}

export interface PurgeDeps {
  readonly writer: ChainWriter;
  readonly signer: LedgerSigner;
  /** The full check of the stored ledger: records, signatures, purges and the remembered checkpoint. */
  readonly verify: (target: Target) => Promise<LedgerVerification>;
  readonly now: () => IsoTimestamp;
}

interface Cut {
  readonly through: number;
  readonly anchor: Digest;
  readonly receiptIds: readonly string[];
}

const PAGE = 500;

/** The longest run of records from the front that were all written before `cutoff`. */
async function findCut({ log }: Target, cutoff: number): Promise<Cut | undefined> {
  const { last, firstRetained } = await log.bounds();
  const receiptIds: string[] = [];
  let before: LedgerRecord | undefined;
  let after = firstRetained - 1;
  scan: while (after < last) {
    const records = await readRecords(log, after, Math.min(PAGE, last - after));
    if (records.length === 0) break;
    for (const record of records) {
      const writtenAt = Date.parse(record.recordedAt);
      if (!(writtenAt < cutoff)) break scan;
      if (record.kind === 'receipt' && typeof record.body['id'] === 'string') receiptIds.push(record.body['id']);
      before = record;
      after = record.sequence;
    }
  }
  return before && { through: before.sequence, anchor: before.hash, receiptIds };
}

/** Rejects, and reports, unless the whole stored ledger verifies. */
async function mustVerify({ writer, verify }: PurgeDeps, target: Target): Promise<void> {
  const { ok, findings } = await verify(target);
  const [first] = findings;
  if (ok || !first) return;
  const where = first.sequence === undefined ? '' : ` at record ${first.sequence}`;
  const error = new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the ledger does not verify (${first.code}${where}: ${first.detail}); nothing was purged, so that the damage stays visible`);
  await writer.report(target.ledger, error);
  throw error;
}

export async function purgeChain(deps: PurgeDeps, target: Target, cutoff: number, reason: string): Promise<LedgerPurgeResult & { readonly receiptIds: readonly string[] }> {
  const { writer, signer, now } = deps;
  const { ledger, log } = target;
  return writer.exclusive(ledger, async () => {
    await mustVerify(deps, target);
    const cut = await findCut(target, cutoff);
    if (!cut) return { removed: 0, through: 0, receiptIds: [] };
    const statement: PurgeStatement = { ledger, through: cut.through, anchor: cut.anchor, reason, purgedAt: now() };
    const signature = await signer.sign(purgeMessage(statement));
    const purge: Step = () => ({ kind: 'purge', body: { statement, signature } as unknown as JsonObject });
    // The statement and the checkpoint that signs for it are stored together and remembered, and only then is anything removed.
    const [, checkpoint] = await writer.write(target, [purge, writer.checkpointStep(ledger)]);
    if (!checkpoint) throw new PlatformError(ErrorCodes.INTERNAL, 'no purge statement was written');
    await log.raiseWitness({ sequence: checkpoint.sequence, hash: checkpoint.hash });
    const removed = await log.trim(cut.through + 1);
    return { removed, through: cut.through, receiptIds: cut.receiptIds };
  });
}
