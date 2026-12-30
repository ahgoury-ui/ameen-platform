/**
 * Verification of a ledger where it is stored: every retained record, the signed purge that
 * accounts for a start after record 1, every signature, and the checkpoint remembered beside the
 * stream. The ledger's own `verify` and the purge both use it.
 */
import { ErrorCodes, PlatformError, isPlatformError, type CryptoRegistry, type Digest, type PublicKeyRecord, type SignatureAlgorithm } from '@ameen/kernel';
import { snapshot, type Target, type Witness } from './chain.js';
import type { AcceptedDamage, AcceptedRun } from './format.js';
import type { LedgerSigner } from './signer.js';
import { ChainVerifier, type SeenRecovery, type Finding, type LedgerVerification } from './verify.js';

export interface LedgerVerifyOptions {
  /** Keys to trust instead of the signer's own published keys. */
  readonly trustedKeys?: readonly PublicKeyRecord[];
  readonly requireAlgorithms?: readonly SignatureAlgorithm[];
}

export interface StoredDeps {
  readonly signer: LedgerSigner;
  readonly crypto: CryptoRegistry;
  /** The writer's limit of records after the last checkpoint. */
  readonly maxUnsigned: number;
}

const PAGE = 500;
const ATTEMPTS = 4;

/** The bounds and the witness. A witness that cannot be read is a finding, not a reason to give no report. */
async function look(target: Target): Promise<{ last: number; firstRetained: number; witness: Witness | undefined; unreadable: Finding | undefined }> {
  try {
    const { bounds, witness } = await snapshot(target.log);
    return { ...bounds, witness, unreadable: undefined };
  } catch (error) {
    if (!isPlatformError(error) || error.code !== ErrorCodes.INTEGRITY_FAILED) throw error;
    return { ...(await target.log.bounds()), witness: undefined, unreadable: { code: 'witness_mismatch', detail: error.message } };
  }
}

/** A verification, and the hash of the last record it read: what a later look at the ledger continues from. */
export interface VerifiedLedger {
  readonly result: LedgerVerification;
  readonly end: Digest | undefined;
  /** The remembered checkpoint and the last record, as they were when the ledger was read. */
  readonly witness: Witness | undefined;
  readonly stored: { readonly last: number };
  /** The findings a recovery could accept, tied to the records as they were found. */
  readonly accepted: readonly AcceptedDamage[];
  readonly runs: readonly AcceptedRun[];
  /** The runs a recovery accepted, by the records they are on. */
  readonly acceptedRuns: readonly Pick<AcceptedRun, 'code' | 'from' | 'through' | 'count'>[];
  /** The last valid recovery in the ledger. */
  readonly recovery: SeenRecovery | undefined;
  /** An event does not hold the record of its own sequence, or holds no record. */
  readonly unplaced: boolean;
  /** Something was found beyond the most findings that are listed. */
  readonly more: boolean;
}

/** What a second read of a ledger that was verified found, with the ledger held. */
export interface ReadAgain {
  /** The whole of it verifies: every record from the first retained one to the last that was verified. */
  readonly ok: boolean;
  /** The hash of the last record read. */
  readonly end: Digest | undefined;
  /** The runs of findings a verifier that begins behind `behind` finds: what a purge through there states. */
  readonly runs: readonly AcceptedRun[];
}

/**
 * Reads the ledger once more, from its first retained record through `through`, and gives the very
 * same events to two verifiers and to `see`: one verifier of the whole, and one that begins behind
 * `behind`, as a reader after a purge through there does. What a purge states of the second is
 * signed only when the first says that this read verifies: two reads, one verified and one stated,
 * would leave the time between them to whoever has the database.
 */
export async function readAgain(target: Target, deps: StoredDeps, { behind, through }: { readonly behind: number; readonly through: number }, see: (data: unknown) => void): Promise<ReadAgain> {
  const { ledger, log } = target;
  const { firstRetained, last: stored } = await log.bounds();
  const options = { trustedKeys: await deps.signer.publicKeys(), crypto: deps.crypto };
  const whole = new ChainVerifier({ ledger, firstSequence: firstRetained, lastSequence: through }, options);
  const rest = new ChainVerifier({ ledger, firstSequence: behind + 1, lastSequence: through }, options);
  const last = Math.min(through, stored);
  let unplaced = false;
  let at = firstRetained - 1;
  while (at < last) {
    const events = await log.read(at, Math.min(PAGE, last - at));
    const end = events.at(-1);
    if (!end || end.sequence <= at) break;
    for (const event of events) {
      // Behind an accepted gap a page holds fewer records than numbers: what was appended meanwhile is not part of this read.
      if (event.sequence > last) break;
      whole.add(event.data);
      if (event.sequence > behind) rest.add(event.data);
      see(event.data);
      if ((event.data as { readonly sequence?: unknown } | null)?.sequence !== event.sequence) unplaced = true;
    }
    at = end.sequence;
  }
  const result = whole.finish();
  rest.finish();
  return { ok: result.ok && !unplaced, end: whole.end, runs: rest.runs.open };
}

export async function verifyStored(target: Target, deps: StoredDeps, options: LedgerVerifyOptions = {}): Promise<VerifiedLedger> {
  const { ledger, log } = target;
  let trustedKeys = options.trustedKeys ?? (await deps.signer.publicKeys());
  let asked = options.trustedKeys !== undefined;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const { last, firstRetained, witness, unreadable } = await look(target);
    // A ledger that ends before a checkpoint it is known to have had was cut short.
    const expect = { ledger, firstSequence: firstRetained, lastSequence: Math.max(last, witness?.sequence ?? 0), ...(witness ? { witness } : {}) };
    const verifier = new ChainVerifier(expect, {
      trustedKeys,
      ...(options.requireAlgorithms ? { requireAlgorithms: options.requireAlgorithms } : {}),
      maxUnsignedTail: deps.maxUnsigned,
      crypto: deps.crypto,
    });
    let unplaced = false;
    let after = firstRetained - 1;
    while (after < last) {
      const events = await log.read(after, Math.min(PAGE, last - after));
      const end = events.at(-1);
      if (!end || end.sequence <= after) break;
      for (const event of events) {
        if (event.sequence > last) break;
        verifier.add(event.data);
        if ((event.data as { readonly sequence?: unknown } | null)?.sequence !== event.sequence) unplaced = true;
      }
      after = end.sequence;
    }
    // A purge by another writer removed records while they were read: what was read is not one state of the ledger.
    if ((await log.bounds()).firstRetained !== firstRetained) continue;
    const result = verifier.finish();
    // A signature names a key this node does not have on its list: the signer may have begun to use one. Its list is asked for once more, and the ledger read again with it.
    if (!asked && verifier.unknownKeys.length > 0) {
      asked = true;
      const again = await deps.signer.publicKeys(verifier.unknownKeys);
      if (verifier.unknownKeys.some(({ alg, kid }) => again.some((key) => key.alg === alg && key.kid === kid))) {
        trustedKeys = again;
        continue;
      }
    }
    return {
      result: unreadable ? { ...result, ok: false, findings: [unreadable, ...result.findings] } : result,
      end: verifier.end,
      witness,
      stored: { last },
      ...verifier.acceptable(),
      acceptedRuns: verifier.runs.accepted,
      recovery: verifier.recovery,
      unplaced,
      more: verifier.more,
    };
  }
  throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger kept changing while it was checked; check it again');
}
