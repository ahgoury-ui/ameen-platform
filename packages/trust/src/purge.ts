/**
 * Retention purge of a ledger. Old records are removed from the front, never from the middle or
 * the end. A ledger is purged only when all of it verifies: a purge must not carry damage away and
 * sign for what is left. Before anything is removed, the chain receives a signed statement of the
 * last record removed and its hash, and a checkpoint. A verifier accepts a ledger that does not
 * start at record 1 only when it holds such a statement for exactly the records that are gone.
 *
 * The whole ledger is verified before the purge takes the ledger for itself, so that appends do
 * not wait for it. With the ledger held, only what changed since is checked: that the start did
 * not move and that every record added since links on from the end that was verified. Nothing
 * added since is removed.
 */
import { ErrorCodes, PlatformError, type CryptoRegistry, type Digest, type IsoTimestamp, type JsonObject } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Step, type Target } from './chain.js';
import { isHashAlgorithm, purgeMessage, recordDigest, sameDigest, type AcceptedRun, type LedgerRecord, type PurgeStatement } from './format.js';
import type { LedgerSigner } from './signer.js';
import type { VerifiedLedger } from './stored.js';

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
  /** The full check of the stored ledger: records, signatures, purges and the remembered checkpoint. */
  readonly verify: (target: Target) => Promise<VerifiedLedger>;
  /** The runs of findings on the records behind one, as a verifier that begins there finds them. */
  readonly runsBehind: (target: Target, after: number) => Promise<readonly AcceptedRun[]>;
  readonly now: () => IsoTimestamp;
}

type Purged = LedgerPurgeResult & { readonly receiptIds: readonly string[] };

/** What was verified: the first and the last record, and the hash of the last. */
interface Verified {
  readonly first: number;
  readonly last: number;
  readonly end: Digest | undefined;
  /** The runs of findings a recovery accepted. */
  readonly runs: VerifiedLedger['acceptedRuns'];
}

interface Cut {
  readonly through: number;
  readonly anchor: Digest;
  readonly receiptIds: readonly string[];
}

const PAGE = 500;
const ROUNDS = 3;

/**
 * The longest run of records from the front, up to record `through`, that were all written before
 * `cutoff`. It ends only where the next record continues from it: after a recovery a ledger may
 * hold a gap, and what remains must start from the very record the purge names.
 */
async function findCut({ log }: Target, cutoff: number, through: number): Promise<Cut | undefined> {
  const bounds = await log.bounds();
  const last = Math.min(bounds.last, through);
  const receiptIds: string[] = [];
  let before: LedgerRecord | undefined;
  let cut: { readonly end: LedgerRecord; readonly receipts: number } | undefined;
  let after = bounds.firstRetained - 1;
  scan: while (after < last) {
    const records = await readRecords(log, after, Math.min(PAGE, last - after));
    if (records.length === 0) break;
    for (const record of records) {
      if (before && record.sequence === before.sequence + 1 && sameDigest(record.previous, before.hash)) cut = { end: before, receipts: receiptIds.length };
      if (!(Date.parse(record.recordedAt) < cutoff)) {
        before = undefined;
        break scan;
      }
      if (record.kind === 'receipt' && typeof record.body['id'] === 'string') receiptIds.push(record.body['id']);
      before = record;
      after = record.sequence;
    }
  }
  // Everything up to `through` is old: what was added since links on from there, or the purge is refused.
  if (before) cut = { end: before, receipts: receiptIds.length };
  return cut && { through: cut.end.sequence, anchor: cut.end.hash, receiptIds: receiptIds.slice(0, cut.receipts) };
}

function refusal(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, `${detail}; nothing was purged, so that the damage stays visible`);
}

/** The verification of the whole stored ledger. Rejects, and reports, unless it finds nothing. */
async function mustVerify({ writer, verify }: PurgeDeps, target: Target): Promise<Verified> {
  const { result, end, acceptedRuns } = await verify(target);
  const [first] = result.findings;
  if (result.ok) return { first: result.firstSequence, last: result.lastSequence, end, runs: acceptedRuns };
  const where = first?.sequence === undefined ? '' : ` at record ${first.sequence}`;
  const error = refusal(first ? `the ledger does not verify (${first.code}${where}: ${first.detail})` : 'the ledger does not verify: more is wrong than is listed one by one');
  writer.report(target.ledger, error);
  throw error;
}

/** Throws unless the records from the verified end up to `end` are a chain that starts with that very end. */
async function checkAdded({ crypto }: PurgeDeps, { ledger, log }: Target, from: number, hash: Digest, end: number): Promise<void> {
  let previous: Digest | undefined;
  let after = from - 1;
  while (after < end) {
    const records = await readRecords(log, after, Math.min(PAGE, end - after));
    if (records.length === 0) break;
    for (const record of records) {
      const linked = previous ? sameDigest(record.previous, previous) : sameDigest(record.hash, hash);
      const hashed = record.ledger === ledger && isHashAlgorithm(record.hash.alg) && sameDigest(recordDigest(crypto, record.hash.alg, record), record.hash);
      if (record.sequence !== after + 1 || !linked || !hashed) throw refusal(`record ${record.sequence}, stored while the ledger was being verified, does not continue the chain that was verified`);
      previous = record.hash;
      after = record.sequence;
    }
  }
  if (after !== end) throw refusal(`the stored ledger ends at record ${after}, before its end`);
}

/**
 * With the ledger held: whether it still is what was verified, with nothing but linked records
 * added. False when another process purged meanwhile: then it has to be verified again.
 */
async function stillVerified(deps: PurgeDeps, target: Target, verified: Verified, end: number): Promise<boolean> {
  const moved = async (): Promise<boolean> => (await target.log.bounds()).firstRetained !== verified.first;
  if (await moved()) return false;
  // Nothing was there to verify: either nothing is there now, or the look starts over.
  if (!verified.end) return end === 0;
  try {
    await checkAdded(deps, target, verified.last, verified.end, end);
    return true;
  } catch (error) {
    if (await moved()) return false;
    deps.writer.report(target.ledger, error);
    throw error;
  }
}

/**
 * A run of findings that a recovery accepted is tied to all its records. Where the purge removes
 * the front of one, or a record before it without which a verifier finds fewer of them, the
 * statement says what a verifier that begins behind the purge finds of that kind, inside the
 * records of the run and nowhere else: the ledger verified as a whole, so this is damage that was accepted.
 */
async function leftOfRuns(deps: PurgeDeps, target: Target, verified: Verified, through: number): Promise<readonly AcceptedRun[]> {
  const kept = verified.runs.filter((run) => through < run.through);
  if (kept.length === 0) return [];
  const found = await deps.runsBehind(target, through);
  return found.filter((left) => kept.some((run) => run.code === left.code && run.from <= left.from && left.through <= run.through && left.count <= run.count));
}

async function purgeVerified(deps: PurgeDeps, target: Target, verified: Verified, cutoff: number, reason: string): Promise<Purged | undefined> {
  const { writer, signer, now } = deps;
  const { ledger, log } = target;
  // The end as it is stored now, checked against the remembered checkpoint and against what this process wrote.
  const head = await writer.currentHead(target);
  if (!(await stillVerified(deps, target, verified, head.sequence))) return undefined;
  const cut = await findCut(target, cutoff, verified.last);
  if (!cut) return { removed: 0, through: 0, receiptIds: [] };
  const left = await leftOfRuns(deps, target, verified, cut.through);
  const statement: PurgeStatement = { ledger, through: cut.through, anchor: cut.anchor, reason, ...(left.length > 0 ? { runs: left } : {}), purgedAt: now() };
  const signature = await signer.sign(purgeMessage(statement));
  const purge: Step = () => ({ kind: 'purge', body: { statement, signature } as unknown as JsonObject });
  // The statement and the checkpoint that signs for it are stored together and remembered, and only then is anything removed.
  const [, checkpoint] = await writer.write(target, [purge, writer.checkpointStep(ledger)]);
  if (!checkpoint) throw new PlatformError(ErrorCodes.INTERNAL, 'no purge statement was written');
  await log.raiseWitness({ sequence: checkpoint.sequence, hash: checkpoint.hash });
  const removed = await log.trim(cut.through + 1);
  return { removed, through: cut.through, receiptIds: cut.receiptIds };
}

export async function purgeChain(deps: PurgeDeps, target: Target, cutoff: number, reason: string): Promise<Purged> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const verified = await mustVerify(deps, target);
    const purged = await deps.writer.exclusive(target.ledger, () => purgeVerified(deps, target, verified, cutoff, reason));
    if (purged) return purged;
  }
  throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger kept changing while its purge was prepared; purge it again');
}
