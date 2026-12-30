/**
 * What an operator can do about a damaged ledger: see exactly what is wrong, and, when two people
 * have decided it, let the ledger go on with a signed record of the damage in it. Nothing stored is
 * changed or removed. See docs/decisions/0059-recovery-of-a-damaged-ledger.md.
 */
import { ErrorCodes, PlatformError, canonicalJson, isPlatformError, type CryptoRegistry, type Digest, type HashAlgorithm, type IsoTimestamp, type JsonObject } from '@ameen/kernel';
import type { ChainWriter, Position, Step, Target } from './chain.js';
import { genesisDigest, recoveryMessage, type AcceptedDamage, type AcceptedRun, type RecoveryStatement } from './format.js';
import { readRecords } from './chain-log.js';
import { recoveryAt, statementOf } from './recovery-record.js';
import type { LedgerSigner } from './signer.js';
import type { VerifiedLedger } from './stored.js';
import type { Finding, LedgerVerification } from './verify.js';

export interface LedgerDamage {
  /** False: the ledger verifies and takes records, and there is nothing to recover from. */
  readonly damaged: boolean;
  readonly verification: LedgerVerification;
  /** Why this process writes nothing to the ledger; absent when it does. */
  readonly refused?: string;
  /** The last record the ledger is known to have had, when it ends before it. */
  readonly lostThrough?: number;
  /** The digest of this damage. A recovery names it, so that what was decided on is what is recovered from. */
  readonly state: Digest;
  /** Why no recovery is possible, so that a restore from a backup is what is left. */
  readonly beyondRecovery?: string;
}

export interface LedgerRecovery {
  /** The digest of the damage that was decided on. */
  readonly state: Digest;
  readonly reason: string;
  /** Who decided: at least two people. */
  readonly approvedBy: readonly string[];
}

export interface RecoveryDeps {
  readonly writer: ChainWriter;
  readonly signer: LedgerSigner;
  readonly crypto: CryptoRegistry;
  readonly hashAlgorithm: HashAlgorithm;
  readonly verify: (target: Target) => Promise<VerifiedLedger>;
  readonly now: () => IsoTimestamp;
}

const ROUNDS = 4;

interface Looked {
  readonly damage: LedgerDamage;
  readonly verified: VerifiedLedger;
  readonly end: Position;
  readonly accepted: readonly AcceptedDamage[];
  readonly runs: readonly AcceptedRun[];
  readonly noted: readonly string[];
}

function beyond(verified: VerifiedLedger): string | undefined {
  const { result, unplaced, more } = verified;
  const unreadable = result.findings.find(({ code }) => code === 'malformed' || code === 'out_of_order');
  if (unplaced || unreadable) return 'a stored record cannot be read as a record of its place';
  if (more) return 'more is wrong than one recovery can state: findings that belong to no record, or more runs of findings than it takes';
  if (result.findings.some(({ code, sequence }) => code === 'checkpoint_invalid' && sequence === undefined)) return 'no trusted key is available';
  return undefined;
}

/** Call inside `exclusive`. */
async function look({ writer, crypto, hashAlgorithm, verify }: RecoveryDeps, target: Target): Promise<Looked> {
  const refused = await writer.refusal(target);
  const verified = await verify(target);
  const { result, witness, stored } = verified;
  const reached = Math.max(witness?.sequence ?? 0, writer.reached(target.ledger));
  const lost = reached > stored.last ? { lostThrough: reached } : {};
  const { accepted, runs } = verified;
  const stated = ({ code, sequence }: Finding): boolean => accepted.some((one) => one.code === code && one.sequence === sequence) || (sequence !== undefined && runs.some((run) => run.code === code && run.from <= sequence && sequence <= run.through));
  const beyondRecovery = beyond(verified);
  const noted = result.findings.filter((finding) => !stated(finding)).map(({ code }) => code);
  const end: Position = { sequence: stored.last, hash: verified.end ?? genesisDigest(crypto, hashAlgorithm, target.ledger) };
  // Records added since to a ledger that is damaged further back do not make it another damage. Where the end itself
  // is lost or not as it was seen, no finding names what is there now, so the end is named as it was looked at.
  const atTheEnd = refused !== undefined || noted.length > 0 || lost.lostThrough !== undefined;
  const about = { ledger: target.ledger, accepted, ...(runs.length > 0 ? { runs } : {}), noted, refused: refused !== undefined, ...lost, ...(atTheEnd ? { end: { sequence: end.sequence, hash: end.hash } } : {}) };
  const damage: LedgerDamage = {
    damaged: refused !== undefined || !result.ok,
    verification: result,
    ...(refused === undefined ? {} : { refused }),
    ...lost,
    state: crypto.hash('sha-256', canonicalJson(about)),
    ...(beyondRecovery === undefined ? {} : { beyondRecovery }),
  };
  return { damage, verified, end, accepted, runs, noted };
}

export function inspectLedger(deps: RecoveryDeps, target: Target): Promise<LedgerDamage> {
  return deps.writer.exclusive(target.ledger, async () => (await look(deps, target)).damage);
}

function recoveryStep({ signer, now }: RecoveryDeps, target: Target, { damage, accepted, runs, noted }: Looked, recovery: LedgerRecovery): Step {
  return async (after) => {
    const statement: RecoveryStatement = {
      ledger: target.ledger,
      sequence: after.sequence,
      hash: after.hash,
      accepted,
      ...(runs.length > 0 ? { runs } : {}),
      noted,
      ...(damage.lostThrough === undefined ? {} : { lostThrough: damage.lostThrough }),
      state: damage.state,
      reason: recovery.reason,
      approvedBy: [...recovery.approvedBy],
      recoveredAt: now(),
    };
    return { kind: 'recovery', body: { statement, signature: await signer.sign(recoveryMessage(statement)) } as unknown as JsonObject };
  };
}

/**
 * Lets the ledger go on. The same recovery asked for again, after it was cut off or its answer was
 * lost, finishes and changes nothing more; a recovery decided on other damage is refused.
 */
export function recoverLedger(deps: RecoveryDeps, target: Target, recovery: LedgerRecovery): Promise<LedgerVerification> {
  const { writer } = deps;
  return writer.exclusive(target.ledger, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const looked = await look(deps, target);
      const { damage, verified } = looked;
      const written = verified.recovery;
      if (written && written.state.value === recovery.state.value) {
        if (damage.refused !== undefined && written.checkpoint) await writer.startAgain(target, written, written.checkpoint);
        return (await deps.verify(target)).result;
      }
      if (!damage.damaged) throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger verifies and takes records: there is nothing to recover from');
      if (damage.beyondRecovery !== undefined) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, `no recovery is possible: ${damage.beyondRecovery}; restore the ledger from a backup that verifies`);
      if (damage.state.value !== recovery.state.value) throw new PlatformError(ErrorCodes.CONFLICT, 'the damage is not the one that was decided on; look at it again');
      try {
        await writer.continueFrom(target, looked.end, recoveryStep(deps, target, looked, recovery));
        return (await deps.verify(target)).result;
      } catch (error) {
        // Another node added a record to a ledger that is damaged further back: look again and continue from the new end.
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
      }
    }
    throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger kept changing while it was recovered; try again');
  });
}

/** The records of a beginning are there, and nobody was told: nodes that remember the ledger before it are now. What was added since stays the end. */
async function finishBeginning(writer: ChainWriter, deps: Pick<RecoveryDeps, 'signer' | 'crypto'>, target: Target, witness: Position | undefined): Promise<void> {
  const [first, checkpoint] = await readRecords(target.log, 0, 2);
  const state = await recoveryAt(target.log, target.ledger, 1, deps);
  if (!first || !checkpoint || state === undefined || statementOf(first)?.beganAgain !== true) return;
  await writer.startAgain(target, { sequence: first.sequence, state: { ...checkpoint.hash, value: state } }, witness ?? checkpoint);
}

/**
 * Begins the ledger of a tenant that was erased and is made again under the same id. Processes that
 * still remember the ledger before it would find the new one cut short, which is what damage looks
 * like; a signed first record tells them, and everybody who reads it later, that the old one was
 * erased by decision of two people. Asked for again after it was cut off, it finishes; to a ledger
 * that has begun it adds nothing, also when somebody emptied it since: that is damage.
 */
export function beginLedger({ writer, signer, crypto, hashAlgorithm, now }: RecoveryDeps, target: Target, { reason, approvedBy }: Omit<LedgerRecovery, 'state'>): Promise<void> {
  return writer.exclusive(target.ledger, async () => {
    const witness = await target.log.readWitness();
    if ((await target.log.bounds()).last > 0) return witness?.recovery === undefined ? finishBeginning(writer, { signer, crypto }, target, witness) : undefined;
    // An erasure leaves no remembered checkpoint, and a beginning does.
    if (witness) return;
    const recoveredAt = now();
    const state = crypto.hash('sha-256', canonicalJson({ ledger: target.ledger, beganAgain: recoveredAt, reason }));
    const hash = genesisDigest(crypto, hashAlgorithm, target.ledger);
    await writer.continueFrom(target, { sequence: 0, hash }, async () => {
      const statement: RecoveryStatement = { ledger: target.ledger, sequence: 0, hash, accepted: [], noted: [], beganAgain: true, state, reason, approvedBy: [...approvedBy], recoveredAt };
      return { kind: 'recovery', body: { statement, signature: await signer.sign(recoveryMessage(statement)) } as unknown as JsonObject };
    });
  });
}
