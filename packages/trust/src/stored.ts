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

/**
 * The runs of findings on the records behind `after` and up to `through`, as a verifier that begins
 * there finds them: what a purge through `after` states, so that what a recovery accepted of them
 * stays accepted. `through` is the last record that was verified: nothing added since is stated.
 */
export async function runsBehind(target: Target, deps: StoredDeps, after: number, through: number): Promise<readonly AcceptedRun[]> {
  const last = Math.min(through, (await target.log.bounds()).last);
  const verifier = new ChainVerifier({ ledger: target.ledger, firstSequence: after + 1, lastSequence: last }, { trustedKeys: await deps.signer.publicKeys(), crypto: deps.crypto });
  let at = after;
  while (at < last) {
    const events = await target.log.read(at, Math.min(PAGE, last - at));
    const end = events.at(-1);
    if (!end || end.sequence <= at) break;
    for (const event of events) verifier.add(event.data);
    at = end.sequence;
  }
  verifier.finish();
  return verifier.runs.open;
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
