/**
 * Retention purge of a ledger. Old records are removed from the front, never from the middle or
 * the end. A ledger is purged only when all of it verifies: a purge must not carry damage away and
 * sign for what is left. Before anything is removed, the chain receives a signed statement of the
 * last record removed and its hash, and a checkpoint. A verifier accepts a ledger that does not
 * start at record 1 only when it holds such a statement for exactly the records that are gone.
 *
 * The whole ledger is verified before the purge takes the ledger for itself, so that appends do
 * not wait for it. With the ledger held it is read once more, and nothing is signed or removed
 * that this read does not show to be what was verified: every record hashed as it says and
 * continuing from the one before, up to the very end that was verified. Where that cannot show it,
 * because the ledger holds accepted damage to its hashes or links, or where the purge cuts a run
 * of accepted findings and has to state what is left of it, the read is verified in full, and what
 * is stated is taken from that same read. Records added since must link on from the verified end;
 * nothing added since is removed. See decision 0059.
 */
import { ErrorCodes, PlatformError, type CryptoRegistry, type Digest, type IsoTimestamp, type JsonObject } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Step, type Target } from './chain.js';
import { isHashAlgorithm, purgeMessage, readRecord, recordDigest, sameDigest, type AcceptedRun, type LedgerRecord, type PurgeStatement } from './format.js';
import type { LedgerSigner } from './signer.js';
import { wrongIn } from './said.js';
import type { ReadAgain, VerifiedLedger } from './stored.js';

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
  /** One more read of the ledger through a record, verified as a whole and as a reader behind another record finds it. */
  readonly readAgain: (target: Target, range: { readonly behind: number; readonly through: number }, see: (data: unknown) => void) => Promise<ReadAgain>;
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
 * Takes the records from the front one at a time and finds the longest run of them, up to record
 * `through`, that were all written before `cutoff`. It ends only where the next record continues
 * from it: after a recovery a ledger may hold a gap, and what remains must start from the very
 * record the purge names. Beside it, whether the records are one chain: each hashed as it says, and
 * continuing from the one before.
 */
function cutFinder(crypto: CryptoRegistry, ledger: string, cutoff: number, through: number): { add(record: LedgerRecord): void; cut(): Cut | undefined; chain(): { readonly whole: boolean; readonly first: number | undefined; readonly end: LedgerRecord | undefined } } {
  const receiptIds: string[] = [];
  let before: LedgerRecord | undefined;
  let found: { readonly end: LedgerRecord; readonly receipts: number } | undefined;
  let old = true;
  let [whole, first, last]: [boolean, number | undefined, LedgerRecord | undefined] = [true, undefined, undefined];
  const hashed = (record: LedgerRecord): boolean => {
    try {
      return record.ledger === ledger && isHashAlgorithm(record.hash.alg) && sameDigest(recordDigest(crypto, record.hash.alg, record), record.hash);
    } catch {
      return false;
    }
  };
  return {
    add(record) {
      if (!hashed(record) || (last !== undefined && (record.sequence !== last.sequence + 1 || !sameDigest(record.previous, last.hash)))) whole = false;
      first ??= record.sequence;
      last = record;
      if (!old || record.sequence > through) return;
      if (before && record.sequence === before.sequence + 1 && sameDigest(record.previous, before.hash)) found = { end: before, receipts: receiptIds.length };
      if (!(Date.parse(record.recordedAt) < cutoff)) {
        [old, before] = [false, undefined];
        return;
      }
      if (record.kind === 'receipt' && typeof record.body['id'] === 'string') receiptIds.push(record.body['id']);
      before = record;
    },
    cut() {
      // Everything up to `through` is old: what was added since links on from there, or the purge is refused.
      const end = before ? { end: before, receipts: receiptIds.length } : found;
      return end && { through: end.end.sequence, anchor: end.end.hash, receiptIds: receiptIds.slice(0, end.receipts) };
    },
    chain: () => ({ whole, first, end: last }),
  };
}

const sameCut = (one: Cut | undefined, other: Cut): boolean => one !== undefined && one.through === other.through && sameDigest(one.anchor, other.anchor) && one.receiptIds.join('\n') === other.receiptIds.join('\n');

function refusal(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, `${detail}; nothing was purged, so that the damage stays visible`);
}

/** The verification of the whole stored ledger. Rejects, and reports, unless it finds nothing. */
async function mustVerify({ writer, verify }: PurgeDeps, target: Target): Promise<Verified> {
  const { result, end, acceptedRuns } = await verify(target);
  if (result.ok) return { first: result.firstSequence, last: result.lastSequence, end, runs: acceptedRuns };
  const error = refusal(`the ledger does not verify (${wrongIn(result)[0] ?? ''})`);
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
 * Where the purge cuts, and what it states of the runs of accepted findings, taken from records
 * that are shown to be the ones that were verified. The ledger is read once, with it held: where
 * every record of that read is hashed as it says and continues from the one before, from the first
 * that was verified to the very end that was, the read is what was verified, since nobody without
 * a key can make another chain that ends there. That does not hold for a ledger with accepted
 * damage to its hashes or links, and it does not say what a reader behind the purge finds: a run
 * of findings that a recovery accepted is tied to all its records, and a finding that was accepted
 * one by one to its place in the list, so a purge that removes the front of a run, or a record
 * before one without which fewer of it are found, states the runs such a reader finds. In both
 * cases the ledger is read a second time and that read is verified in full, as a whole and from
 * behind the cut, on the very same events; the purge is refused unless the whole verifies, ends
 * where the verified ledger ended, and cuts where the first read did. Nothing added since is stated.
 */
async function checkedCut(deps: PurgeDeps, target: Target, verified: Verified, cutoff: number): Promise<{ readonly cut: Cut; readonly left: readonly AcceptedRun[] } | 'nothing' | 'moved'> {
  const changed = (): PlatformError => {
    const error = refusal('the stored ledger is not what was verified a moment ago: a record of it was changed, removed or put in its place while the purge was prepared');
    deps.writer.report(target.ledger, error);
    return error;
  };
  const isEnd = (end: Digest | undefined): boolean => end !== undefined && verified.end !== undefined && sameDigest(end, verified.end);
  const read = cutFinder(deps.crypto, target.ledger, cutoff, verified.last);
  let after = verified.first - 1;
  while (after < verified.last) {
    const records = await readRecords(target.log, after, Math.min(PAGE, verified.last - after));
    if (records.length === 0) break;
    for (const record of records) read.add(record);
    after = (records.at(-1) as LedgerRecord).sequence;
  }
  const cut = read.cut();
  if (!cut) return 'nothing';
  const chain = read.chain();
  const pinned = chain.whole && chain.first === verified.first && chain.end?.sequence === verified.last && isEnd(chain.end.hash);
  const cuts = verified.runs.some((run) => cut.through < run.through);
  if (pinned && !cuts) return { cut, left: [] };
  const second = cutFinder(deps.crypto, target.ledger, cutoff, verified.last);
  const again = await deps.readAgain(target, { behind: cut.through, through: verified.last }, (data) => {
    const record = readRecord(data);
    if (typeof record !== 'string') second.add(record);
  });
  if (again.ok && isEnd(again.end) && sameCut(second.cut(), cut)) return { cut, left: cuts ? again.runs : [] };
  // Another process purged while this one read: what was read is not one state of the ledger, and it is verified again.
  if ((await target.log.bounds()).firstRetained !== verified.first) return 'moved';
  throw changed();
}

async function purgeVerified(deps: PurgeDeps, target: Target, verified: Verified, cutoff: number, reason: string): Promise<Purged | undefined> {
  const { writer, signer, now } = deps;
  const { ledger, log } = target;
  // The end as it is stored now, checked against the remembered checkpoint and against what this process wrote.
  const head = await writer.currentHead(target);
  if (!(await stillVerified(deps, target, verified, head.sequence))) return undefined;
  const checked = await checkedCut(deps, target, verified, cutoff);
  if (checked === 'moved') return undefined;
  if (checked === 'nothing') return { removed: 0, through: 0, receiptIds: [] };
  const { cut, left } = checked;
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
