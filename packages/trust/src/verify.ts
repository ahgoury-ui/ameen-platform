/**
 * Verification of a chain of ledger records. It needs the records and the trusted public keys and
 * nothing else: no storage, no network, no tenant context. The same code checks a stored ledger
 * and an exported one.
 */
import {
  ErrorCodes,
  HASH_ALGORITHMS,
  PlatformError,
  cryptoRegistry,
  isPlatformError,
  type CryptoRegistry,
  type Digest,
  type SignatureAlgorithm,
  type VerifyKey,
} from '@ameen/kernel';
import {
  checkpointMessage,
  genesisDigest,
  isHashAlgorithm,
  isPlainRecord,
  purgeMessage,
  recoveryMessage,
  readRecord,
  receiptMessage,
  recordDigest,
  sameDigest,
  type AcceptedDamage,
  type AcceptedRun,
  type CheckpointStatement,
  type LedgerRecord,
  type LedgerSignature,
  type PurgeStatement,
} from './format.js';
import { FindingRuns } from './finding-runs.js';
import { digestOrNull, endFindings, keyOf, signatureAlgorithms, startFindings } from './verify-ends.js';
import { foundDigest, isAcceptable, soundRuns, statementOf } from './recovery-record.js';
import { momentOf } from './key-validity.js';
import { checkSignature, importVerifyKeys, namedIn, signedUntil } from './signer.js';
import type { KeyName } from './signing-keys.js';
import type { ChainExpectation, Finding, FindingCode, LedgerVerification, SeenRecovery, VerifierOptions } from './verify-types.js';

export type { ChainExpectation, Finding, FindingCode, LedgerVerification, SeenRecovery, VerifierOptions } from './verify-types.js';

const MAX_FINDINGS = 200;
/** The most records after the last checkpoint that any limit of a writer allows. */
export const MAX_UNSIGNED = 1000;
/** How far the clocks of two signers may differ before a key that signs behind a signature made after its end is a finding. */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;


/** Checks records one at a time, in the order given, and reports everything it found at the end. */
export class ChainVerifier {
  readonly #expect: ChainExpectation;
  readonly #crypto: CryptoRegistry;
  readonly #keys: readonly VerifyKey[];
  readonly #require: readonly SignatureAlgorithm[];
  readonly #hashes: readonly string[];
  readonly #signedHead: boolean;
  readonly #maxTail: number;
  /** The trusted keys by name, also those of an algorithm this runtime lacks. */
  readonly #trusted: readonly string[];
  /** Algorithms of the trusted keys: a signature without one of them is pointed out. */
  readonly #trustedAlgorithms: readonly string[];
  /** The sequence of the last valid checkpoint record. */
  #signedAt = 0;
  /** The latest time a valid signature before the present record was made at, since the last recovery, and its record. */
  #latest: { readonly moment: number; readonly sequence: number } | undefined;
  /** The findings on the record that is being added: they are placed when all of it was looked at. */
  #adding: Finding[] | undefined;
  readonly #runs: FindingRuns;
  readonly #runOf = new Map<Finding, number>();
  /** Keys that signatures name and that are not among the trusted ones: a few, for whoever can ask for a newer list. */
  readonly #unknown = new Map<string, KeyName>();
  #witnessSeen = false;
  #findings: Finding[] = [];
  /** Findings a recovery accepted, as far as the ledger was read: they take no room among those that are listed. */
  readonly #settled: Finding[] = [];
  readonly #notices = new Set<string>();
  /** Signed purges seen: the sequence each purged through, and the hash it names for that record. */
  readonly #purged = new Map<number, Digest>();
  readonly #lacking = new Set<string>();
  #nextSequence: number;
  #previous: Digest | undefined;
  #first: LedgerRecord | undefined;
  #last: LedgerRecord | undefined;
  /** Records something was found on, and for those between two records the one before: what a recovery accepts is tied to them. */
  readonly #found = new Map<string, Digest | null>();
  readonly #recovered = new Map<string, Digest>();
  #recovery: SeenRecovery | undefined;
  #counts = { records: 0, checkpoints: 0, receipts: 0, purges: 0, recoveries: 0 };
  #checkpointedThrough = 0;
  #dropped = 0;

  constructor(expect: ChainExpectation, options: VerifierOptions) {
    this.#expect = expect;
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#runs = new FindingRuns(this.#crypto);
    this.#keys = importVerifyKeys(this.#crypto, options.trustedKeys);
    this.#require = options.requireAlgorithms ?? ['ed25519'];
    this.#hashes = options.allowHashes ?? HASH_ALGORITHMS;
    this.#signedHead = options.requireSignedHead ?? false;
    this.#maxTail = options.maxUnsignedTail ?? 0;
    this.#trustedAlgorithms = [...new Set(options.trustedKeys.map((key) => key.alg as string))];
    this.#trusted = options.trustedKeys.map((key) => `${key.alg} ${key.kid}`);
    this.#nextSequence = expect.firstSequence;
    if (this.#keys.length === 0) this.#find('checkpoint_invalid', undefined, 'no trusted key was given, so no signature can be checked');
  }

  #find(code: FindingCode, sequence: number | undefined, detail: string): void {
    const finding: Finding = sequence === undefined ? { code, detail } : { code, sequence, detail };
    if (this.#adding) this.#adding.push(finding);
    else this.#place(finding, undefined);
  }

  /** Lists a finding while there is room. One that is not listed and is in no run is more than can be stated. */
  #place(finding: Finding, run: number | undefined): void {
    if (run !== undefined) this.#runOf.set(finding, run);
    if (this.#findings.length < MAX_FINDINGS) this.#findings.push(finding);
    else if (run === undefined) this.#dropped += 1;
    else this.#runOf.delete(finding);
  }

  /** Runs a signature check and turns a failure into a finding. */
  #signed(code: FindingCode, sequence: number, what: string, signature: unknown, at: unknown, message: () => string): boolean {
    try {
      const unverified = checkSignature(signature as LedgerSignature, message(), this.#keys, { require: this.#require, crypto: this.#crypto, at });
      this.#inOrder(signature as LedgerSignature);
      const made = momentOf((signature as LedgerSignature).signedAt ?? at);
      // A recovery is where two people let the ledger go on: the order begins again with it.
      if (made !== undefined && (what === 'recovery' || !this.#latest || made > this.#latest.moment)) this.#latest = { moment: made, sequence };
      for (const alg of unverified) this.#notices.add(`${alg} signatures are present but cannot be checked by this runtime`);
      // A signature that lacks an algorithm the verifier holds a key for is valid, and weaker than the keys promise.
      const carried = signatureAlgorithms(signature);
      for (const alg of this.#trustedAlgorithms) {
        if (carried.includes(alg) || this.#lacking.has(alg)) continue;
        this.#lacking.add(alg);
        this.#notices.add(`some signatures carry no ${alg} signature, although a trusted ${alg} key was given; the first is on record ${sequence}`);
      }
      return true;
    } catch (error) {
      for (const name of namedIn(signature)) {
        if (this.#unknown.size < 8 && !this.#trusted.includes(`${name.alg} ${name.kid}`)) this.#unknown.set(`${name.alg} ${name.kid}`, name);
      }
      this.#find(code, sequence, `${what}: ${isPlatformError(error) ? `${error.code}: ${error.message}` : 'the signature could not be read'}`);
      return false;
    }
  }

  /**
   * A key signs nothing behind a signature that was made after its validity ended: whoever holds a
   * key that was retired, and gives what they sign an earlier time, is found where a valid signature
   * of a later time stands before theirs. Only times that are signed for count, and only since the
   * last recovery. See decision 0118 for what this stops and what it does not.
   */
  #inOrder(signature: LedgerSignature): void {
    const until = signedUntil(signature, this.#keys);
    const latest = this.#latest;
    if (latest && latest.moment - CLOCK_TOLERANCE_MS >= until) {
      throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `it is signed with a key whose validity ended at ${new Date(until).toISOString()}, and stands behind record ${latest.sequence}, which was signed at ${new Date(latest.moment).toISOString()}: a key signs nothing after its time`);
    }
  }

  /** The keys that signatures named and that were not among the trusted ones. */
  get unknownKeys(): readonly KeyName[] {
    return [...this.#unknown.values()];
  }

  /** For input that is not a record at all: a line that is not the JSON of one. */
  refuse(detail: string): void {
    this.#find('malformed', undefined, `after record ${this.#nextSequence - 1}: ${detail}`);
  }

  add(value: unknown): void {
    const record = readRecord(value);
    if (typeof record === 'string') {
      this.#find('malformed', undefined, `after record ${this.#nextSequence - 1}: ${record}`);
      return;
    }
    const found = (this.#adding = []);
    this.#counts.records += 1;
    this.#first ??= record;
    const { sequence } = record;
    if (record.ledger !== this.#expect.ledger) this.#find('wrong_ledger', sequence, `the record belongs to ${record.ledger}, not to ${this.#expect.ledger}`);
    if (sequence > this.#nextSequence) this.#find('records_missing', sequence, `records ${this.#nextSequence} to ${sequence - 1} are missing`);
    else if (sequence < this.#nextSequence) this.#find('out_of_order', sequence, `record ${sequence} comes where ${this.#nextSequence} belongs`);
    const hashed = this.#checkHash(record);
    this.#checkWitness(record);
    this.#checkLink(record);
    if (hashed) this.#checkBody(record);
    this.#adding = undefined;
    if (found.length > 0) this.#keepFound(record, found);
    this.#nextSequence = sequence + 1;
    this.#previous = record.hash;
    this.#last = record;
  }

  /** Two records in the same place cannot be told apart by their sequence: nothing found there is ever accepted. */
  #keepFound(record: LedgerRecord, findings: readonly Finding[]): void {
    const digests = new Map<string, Digest | null>();
    for (const { code } of findings) {
      const key = keyOf(code, record.sequence);
      digests.set(key, this.#found.has(key) || digests.has(key) ? null : digestOrNull(() => foundDigest(this.#crypto, code, record, this.#last)));
    }
    for (const finding of findings) {
      const digest = digests.get(keyOf(finding.code, record.sequence)) ?? null;
      const listed = this.#findings.length < MAX_FINDINGS;
      if (listed) this.#found.set(keyOf(finding.code, record.sequence), digest);
      this.#place(finding, isAcceptable(finding.code) ? this.#runs.add(finding.code, record.sequence, finding.detail, digest, listed) : undefined);
    }
  }

  #checkHash(record: LedgerRecord): boolean {
    const { alg } = record.hash;
    if (!isHashAlgorithm(alg) || !this.#hashes.includes(alg) || !this.#crypto.isAvailable(alg)) {
      this.#find('algorithm_refused', record.sequence, `hash algorithm ${String(alg).slice(0, 64)} is not accepted or not available here`);
      return false;
    }
    let computed: Digest;
    try {
      computed = recordDigest(this.#crypto, alg, record);
    } catch {
      this.#find('malformed', record.sequence, 'the record cannot be written as canonical JSON');
      return false;
    }
    if (sameDigest(computed, record.hash)) return true;
    this.#find('hash_mismatch', record.sequence, 'the content does not match its hash: the record was changed');
    return false;
  }

  /** The record where the last remembered checkpoint stood must be that very checkpoint. */
  #checkWitness(record: LedgerRecord): void {
    const witness = this.#expect.witness;
    if (!witness || record.sequence !== witness.sequence) return;
    this.#witnessSeen = true;
    if (record.kind !== 'checkpoint' || !sameDigest(record.hash, witness.hash)) {
      this.#find('witness_mismatch', record.sequence, 'the record is not the checkpoint the ledger is remembered to have had here: the ledger was rewritten');
    }
  }

  #checkLink(record: LedgerRecord): void {
    let expected = this.#previous;
    if (expected === undefined) {
      // The first record of a whole ledger starts from the genesis digest; after a purge, the signed purge names the anchor.
      if (record.sequence !== 1) return;
      const { alg } = record.previous;
      if (!isHashAlgorithm(alg) || !this.#hashes.includes(alg) || !this.#crypto.isAvailable(alg)) return this.#find('algorithm_refused', 1, 'the genesis digest uses a hash algorithm that is not accepted here');
      expected = genesisDigest(this.#crypto, alg, this.#expect.ledger);
    }
    if (!sameDigest(expected, record.previous)) {
      this.#find('broken_link', record.sequence, 'the record does not continue from the one before it: records were removed, inserted or reordered');
    }
  }

  #checkBody(record: LedgerRecord): void {
    const { body, sequence } = record;
    if (record.kind === 'checkpoint') this.#checkCheckpoint(record);
    if (record.kind === 'purge') this.#checkPurge(record);
    if (record.kind === 'recovery') this.#checkRecovery(record);
    if (record.kind === 'receipt') {
      this.#counts.receipts += 1;
      const tenantId = body['tenantId'];
      if (typeof tenantId !== 'string' || `tenant/${tenantId}` !== record.ledger) this.#find('receipt_invalid', sequence, 'the receipt names another tenant than its ledger');
      this.#signed('receipt_invalid', sequence, 'receipt', body['signature'], (body['timings'] as { readonly recordedAt?: unknown } | undefined)?.recordedAt, () => receiptMessage(body));
    }
  }

  #checkCheckpoint(record: LedgerRecord): void {
    this.#counts.checkpoints += 1;
    const statement = record.body['statement'];
    if (!isPlainRecord(statement) || !isPlainRecord(statement['hash'])) return this.#find('checkpoint_invalid', record.sequence, 'the checkpoint has no statement');
    const stated = statement as unknown as CheckpointStatement;
    const fits = stated.ledger === record.ledger && stated.sequence === record.sequence - 1 && sameDigest(stated.hash, record.previous);
    if (!fits) return this.#find('checkpoint_invalid', record.sequence, 'the checkpoint states another position than the one it stands at');
    if (this.#signed('checkpoint_invalid', record.sequence, 'checkpoint', record.body['signature'], stated.createdAt, () => checkpointMessage(stated))) {
      this.#checkpointedThrough = stated.sequence;
      this.#signedAt = record.sequence;
      if (this.#recovery?.sequence === stated.sequence) this.#recovery = { ...this.#recovery, checkpoint: { sequence: record.sequence, hash: record.hash } };
    }
  }

  /** What a valid recovery accepts is damage on record, as long as it is found exactly as it was then. */
  #checkRecovery(record: LedgerRecord): void {
    const stated = statementOf(record);
    if (!stated) return this.#find('recovery_invalid', record.sequence, 'the recovery states another position than the one it stands at, or no decision of two people');
    if (!this.#signed('recovery_invalid', record.sequence, 'recovery', record.body['signature'], stated.recoveredAt, () => recoveryMessage(stated))) return;
    this.#counts.recoveries += 1;
    for (const { code, sequence, found } of stated.accepted) this.#recovered.set(keyOf(code, sequence), found);
    this.#runs.recover(stated.runs ?? []);
    this.#settled.push(...this.#findings.filter((finding) => this.#isAccepted(finding)));
    this.#findings = this.#findings.filter((finding) => !this.#isAccepted(finding));
    this.#recovery = { sequence: record.sequence, state: stated.state, checkpoint: undefined };
    if (stated.beganAgain === true) return void this.#notices.add(`the ledger begins again at record ${record.sequence}: the one before it was erased, by decision of ${stated.approvedBy.join(' and ')}`);
    const lost = stated.lostThrough === undefined ? '' : ` and the loss of records ${stated.sequence + 1} to ${stated.lostThrough}`;
    this.#notices.add(`the ledger was damaged and continued: a signed recovery at record ${record.sequence} accepts ${stated.accepted.length + (stated.runs ?? []).reduce((sum, run) => sum + run.count, 0)} findings${lost}${stated.noted.length > 0 ? `; also found then: ${stated.noted.join(', ')}` : ''}`);
  }

  #checkPurge(record: LedgerRecord): void {
    this.#counts.purges += 1;
    const statement = record.body['statement'];
    if (!isPlainRecord(statement) || !isPlainRecord(statement['anchor'])) return this.#find('purge_invalid', record.sequence, 'the purge has no statement');
    const stated = statement as unknown as PurgeStatement;
    if (stated.ledger !== record.ledger || !Number.isSafeInteger(stated.through) || stated.through < 1 || stated.through >= record.sequence || !soundRuns(stated.runs, record.sequence)) {
      return this.#find('purge_invalid', record.sequence, 'the purge names a range it cannot stand for');
    }
    if (this.#signed('purge_invalid', record.sequence, 'purge', record.body['signature'], stated.purgedAt, () => purgeMessage(stated))) {
      this.#purged.set(stated.through, stated.anchor);
      this.#runs.restate(stated.runs ?? []);
    }
  }

  /** What is wrong with where the ledger begins and ends, which shows only when all of it was read. */
  #checkEnds(): void {
    const [first, last] = [this.#first, this.#last];
    if (first && first.sequence !== 1) this.#found.set(keyOf('unauthorised_gap', first.sequence), digestOrNull(() => foundDigest(this.#crypto, 'unauthorised_gap', first, undefined)));
    for (const { code, sequence, detail } of startFindings(this.#expect, first, first && this.#purged.get(first.sequence - 1))) this.#find(code, sequence, detail);
    if (!last) return;
    const signedEnd = !this.#signedHead || (last.kind === 'checkpoint' && this.#checkpointedThrough === last.sequence - 1);
    for (const { code, sequence, detail } of endFindings(this.#expect, first, last, { signedEnd, witnessSeen: this.#witnessSeen })) this.#find(code, sequence, detail);
    const unsigned = last.sequence - Math.max(this.#signedAt, (first?.sequence ?? 1) - 1);
    if (this.#maxTail > 0 && unsigned > MAX_UNSIGNED) {
      this.#find('unsigned_tail', last.sequence, `${unsigned} records follow the last valid checkpoint; no limit of a writer allows more than ${MAX_UNSIGNED}, so checkpoints were removed, records were added by another hand, or the ledger was written with checkpoints switched off`);
    } else if (this.#maxTail > 0 && unsigned > this.#maxTail) {
      this.#notices.add(`${unsigned} records follow the last valid checkpoint, more than the ${this.#maxTail} this node allows; a node with another setting may have written them, and the next record written here comes with a checkpoint`);
    }
  }

  /** The hash of the last record added; undefined when none was. */
  get end(): Digest | undefined {
    return this.#last?.hash;
  }

  /** The last valid recovery, with the checkpoint after it. */
  get recovery(): SeenRecovery | undefined {
    return this.#recovery;
  }

  /** The runs a recovery accepted, and those nobody accepted, each tied to what it was found on. Call after `finish`. */
  get runs(): { readonly accepted: ReturnType<FindingRuns['accepted']>; readonly open: readonly AcceptedRun[] } {
    return { accepted: this.#runs.accepted(), open: this.#runs.acceptable() };
  }

  /** Whether more was found than can be stated: findings that are neither listed nor in a run. */
  get more(): boolean {
    return this.#dropped > 0 || this.#runs.unstatable;
  }

  /**
   * What a recovery could accept, each tied to what it was found on: the findings one by one, or,
   * where not all of them are listed, the runs they are in and one by one what is in none. Call after `finish`.
   */
  acceptable(): { readonly accepted: readonly AcceptedDamage[]; readonly runs: readonly AcceptedRun[] } {
    const runs = this.#runs.overflows ? this.#runs.acceptable() : [];
    const accepted = this.#findings.flatMap((finding) => {
      const { code, sequence } = finding;
      const found = sequence === undefined ? undefined : this.#found.get(keyOf(code, sequence));
      const inRun = runs.length > 0 && this.#runs.statable(this.#runOf.get(finding));
      return sequence === undefined || !found || !isAcceptable(code) || inRun ? [] : [{ code, sequence, found }];
    });
    return { accepted, runs };
  }

  #isAccepted(finding: Finding): boolean {
    const { code, sequence } = finding;
    if (sequence === undefined) return false;
    if (this.#runs.isAccepted(this.#runOf.get(finding))) return true;
    const [recovered, found] = [this.#recovered.get(keyOf(code, sequence)), this.#found.get(keyOf(code, sequence))];
    return recovered !== undefined && !!found && sameDigest(recovered, found);
  }

  finish(): LedgerVerification {
    this.#checkEnds();
    const all = [...this.#settled, ...this.#findings];
    const accepted = all.filter((finding) => this.#isAccepted(finding));
    const findings = all.filter((finding) => !this.#isAccepted(finding));
    const unlisted = this.#dropped + this.#runs.unlisted;
    if (unlisted > 0) this.#notices.add(`${unlisted} further findings are not listed${this.#runs.unlisted > 0 ? `; ${this.#runs.unlisted} of them are in the runs, which say on which records` : ''}`);
    return {
      ok: findings.length === 0 && unlisted === 0,
      ledger: this.#expect.ledger,
      firstSequence: this.#first?.sequence ?? this.#expect.firstSequence,
      lastSequence: this.#last?.sequence ?? this.#expect.lastSequence,
      ...this.#counts,
      checkpointedThrough: this.#checkpointedThrough,
      findings,
      accepted,
      ...(this.#runs.overflows ? { runs: this.#runs.shown() } : {}),
      notices: [...this.#notices],
    };
  }
}

/** Checks records that are already in memory. */
export function verifyChain(records: Iterable<unknown>, expect: ChainExpectation, options: VerifierOptions): LedgerVerification {
  const verifier = new ChainVerifier(expect, options);
  for (const record of records) verifier.add(record);
  return verifier.finish();
}
