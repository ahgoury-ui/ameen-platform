/**
 * Verification of a chain of ledger records. It needs the records and the trusted public keys and
 * nothing else: no storage, no network, no tenant context. The same code checks a stored ledger
 * and an exported one.
 */
import {
  HASH_ALGORITHMS,
  cryptoRegistry,
  isPlatformError,
  type CryptoRegistry,
  type Digest,
  type HashAlgorithm,
  type PublicKeyRecord,
  type SignatureAlgorithm,
  type VerifyKey,
} from '@ameen/kernel';
import {
  checkpointMessage,
  genesisDigest,
  isHashAlgorithm,
  isPlainRecord,
  purgeMessage,
  readRecord,
  receiptMessage,
  recordDigest,
  sameDigest,
  type CheckpointStatement,
  type LedgerRecord,
  type LedgerSignature,
  type PurgeStatement,
} from './format.js';
import { checkSignature, importVerifyKeys } from './signer.js';

export type FindingCode =
  | 'malformed'
  | 'wrong_ledger'
  | 'records_missing'
  | 'out_of_order'
  | 'hash_mismatch'
  | 'broken_link'
  | 'algorithm_refused'
  | 'checkpoint_invalid'
  | 'receipt_invalid'
  | 'purge_invalid'
  | 'unauthorised_gap'
  | 'truncated'
  | 'head_mismatch'
  | 'head_unsigned'
  | 'manifest_invalid';

export interface Finding {
  readonly code: FindingCode;
  /** The record the finding is about, when it is about one. */
  readonly sequence?: number;
  readonly detail: string;
}

export interface LedgerVerification {
  /** True only when there is no finding at all. */
  readonly ok: boolean;
  readonly ledger: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly records: number;
  readonly checkpoints: number;
  readonly receipts: number;
  readonly purges: number;
  /** The highest sequence that a valid checkpoint covers; 0 when none does. Records after it are not yet signed for. */
  readonly checkpointedThrough: number;
  readonly findings: readonly Finding[];
  /** Things a reader should know that are not defects, such as a signature component this runtime cannot check. */
  readonly notices: readonly string[];
}

/** What must be there. It comes from the signed manifest of an export, or from the store's own bounds. */
export interface ChainExpectation {
  readonly ledger: string;
  readonly firstSequence: number;
  /** `firstSequence - 1` when no record is expected. */
  readonly lastSequence: number;
  readonly head?: Digest;
}

export interface VerifierOptions {
  /** Public keys obtained from a source the verifier trusts. Never empty. */
  readonly trustedKeys: readonly PublicKeyRecord[];
  /** Signature algorithms every checkpoint, purge and receipt must carry. Default: `ed25519`. */
  readonly requireAlgorithms?: readonly SignatureAlgorithm[];
  /** Hash algorithms accepted in the chain. Default: every hash the registry knows. */
  readonly allowHashes?: readonly HashAlgorithm[];
  /** The last record must be a checkpoint, so that nothing is unsigned. True for exports. */
  readonly requireSignedHead?: boolean;
  readonly crypto?: CryptoRegistry;
}

const MAX_FINDINGS = 200;

/** Checks records one at a time, in the order given, and reports everything it found at the end. */
export class ChainVerifier {
  readonly #expect: ChainExpectation;
  readonly #crypto: CryptoRegistry;
  readonly #keys: readonly VerifyKey[];
  readonly #require: readonly SignatureAlgorithm[];
  readonly #hashes: readonly string[];
  readonly #signedHead: boolean;
  readonly #findings: Finding[] = [];
  readonly #notices = new Set<string>();
  /** Signed purges seen: the sequence each purged through, and the hash it names for that record. */
  readonly #purged = new Map<number, Digest>();
  #nextSequence: number;
  #previous: Digest | undefined;
  #first: LedgerRecord | undefined;
  #last: LedgerRecord | undefined;
  #counts = { records: 0, checkpoints: 0, receipts: 0, purges: 0 };
  #checkpointedThrough = 0;
  #dropped = 0;

  constructor(expect: ChainExpectation, options: VerifierOptions) {
    this.#expect = expect;
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#keys = importVerifyKeys(this.#crypto, options.trustedKeys);
    this.#require = options.requireAlgorithms ?? ['ed25519'];
    this.#hashes = options.allowHashes ?? HASH_ALGORITHMS;
    this.#signedHead = options.requireSignedHead ?? false;
    this.#nextSequence = expect.firstSequence;
    if (this.#keys.length === 0) this.#find('checkpoint_invalid', undefined, 'no trusted key was given, so no signature can be checked');
  }

  #find(code: FindingCode, sequence: number | undefined, detail: string): void {
    if (this.#findings.length >= MAX_FINDINGS) this.#dropped += 1;
    else this.#findings.push(sequence === undefined ? { code, detail } : { code, sequence, detail });
  }

  /** Runs a signature check and turns a failure into a finding. */
  #signed(code: FindingCode, sequence: number, what: string, signature: unknown, message: () => string): boolean {
    try {
      const unverified = checkSignature(signature as LedgerSignature, message(), this.#keys, { require: this.#require, crypto: this.#crypto });
      for (const alg of unverified) this.#notices.add(`${alg} signatures are present but cannot be checked by this runtime`);
      return true;
    } catch (error) {
      this.#find(code, sequence, `${what}: ${isPlatformError(error) ? `${error.code}: ${error.message}` : 'the signature could not be read'}`);
      return false;
    }
  }

  add(value: unknown): void {
    const record = readRecord(value);
    if (typeof record === 'string') {
      this.#find('malformed', undefined, `after record ${this.#nextSequence - 1}: ${record}`);
      return;
    }
    this.#counts.records += 1;
    this.#first ??= record;
    const { sequence } = record;
    if (record.ledger !== this.#expect.ledger) this.#find('wrong_ledger', sequence, `the record belongs to ${record.ledger}, not to ${this.#expect.ledger}`);
    if (sequence > this.#nextSequence) this.#find('records_missing', sequence, `records ${this.#nextSequence} to ${sequence - 1} are missing`);
    else if (sequence < this.#nextSequence) this.#find('out_of_order', sequence, `record ${sequence} comes where ${this.#nextSequence} belongs`);
    const hashed = this.#checkHash(record);
    this.#checkLink(record);
    if (hashed) this.#checkBody(record);
    this.#nextSequence = sequence + 1;
    this.#previous = record.hash;
    this.#last = record;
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
    if (record.kind === 'receipt') {
      this.#counts.receipts += 1;
      const tenantId = body['tenantId'];
      if (typeof tenantId !== 'string' || `tenant/${tenantId}` !== record.ledger) this.#find('receipt_invalid', sequence, 'the receipt names another tenant than its ledger');
      this.#signed('receipt_invalid', sequence, 'receipt', body['signature'], () => receiptMessage(body));
    }
  }

  #checkCheckpoint(record: LedgerRecord): void {
    this.#counts.checkpoints += 1;
    const statement = record.body['statement'];
    if (!isPlainRecord(statement) || !isPlainRecord(statement['hash'])) return this.#find('checkpoint_invalid', record.sequence, 'the checkpoint has no statement');
    const stated = statement as unknown as CheckpointStatement;
    const fits = stated.ledger === record.ledger && stated.sequence === record.sequence - 1 && sameDigest(stated.hash, record.previous);
    if (!fits) return this.#find('checkpoint_invalid', record.sequence, 'the checkpoint states another position than the one it stands at');
    if (this.#signed('checkpoint_invalid', record.sequence, 'checkpoint', record.body['signature'], () => checkpointMessage(stated))) {
      this.#checkpointedThrough = stated.sequence;
    }
  }

  #checkPurge(record: LedgerRecord): void {
    this.#counts.purges += 1;
    const statement = record.body['statement'];
    if (!isPlainRecord(statement) || !isPlainRecord(statement['anchor'])) return this.#find('purge_invalid', record.sequence, 'the purge has no statement');
    const stated = statement as unknown as PurgeStatement;
    if (stated.ledger !== record.ledger || !Number.isSafeInteger(stated.through) || stated.through < 1 || stated.through >= record.sequence) {
      return this.#find('purge_invalid', record.sequence, 'the purge names a range it cannot stand for');
    }
    if (this.#signed('purge_invalid', record.sequence, 'purge', record.body['signature'], () => purgeMessage(stated))) {
      this.#purged.set(stated.through, stated.anchor);
    }
  }

  /** A ledger that does not start at record 1 must hold the signed purge that removed what came before. */
  #checkStart(): void {
    const { firstSequence, lastSequence } = this.#expect;
    const first = this.#first;
    if (!first) {
      if (lastSequence >= firstSequence || lastSequence > 0) this.#find('truncated', undefined, `no record is present, but the ledger reaches record ${lastSequence}`);
      return;
    }
    if (first.sequence < firstSequence) this.#find('out_of_order', first.sequence, `the ledger is stated to start at record ${firstSequence}`);
    if (first.sequence === 1) return;
    const anchor = this.#purged.get(first.sequence - 1);
    if (!anchor) {
      this.#find('unauthorised_gap', first.sequence, `records 1 to ${first.sequence - 1} are missing and no signed purge accounts for them`);
    } else if (!sameDigest(anchor, first.previous)) {
      this.#find('unauthorised_gap', first.sequence, 'the first record does not continue from the record the signed purge names');
    }
  }

  #checkEnd(): void {
    const { lastSequence, head } = this.#expect;
    const last = this.#last;
    if (!last) return;
    if (last.sequence < lastSequence) this.#find('truncated', last.sequence, `the ledger ends at record ${last.sequence}, but it reaches record ${lastSequence}`);
    if (last.sequence > lastSequence) this.#find('out_of_order', last.sequence, `records beyond the stated end ${lastSequence} are present`);
    if (head && !sameDigest(head, last.hash)) this.#find('head_mismatch', last.sequence, 'the last record is not the one the ledger is stated to end with');
    if (this.#signedHead && (last.kind !== 'checkpoint' || this.#checkpointedThrough !== last.sequence - 1)) {
      this.#find('head_unsigned', last.sequence, 'the ledger does not end with a valid checkpoint, so its end is not signed for');
    }
  }

  finish(): LedgerVerification {
    this.#checkStart();
    this.#checkEnd();
    if (this.#dropped > 0) this.#notices.add(`${this.#dropped} further findings are not listed`);
    return {
      ok: this.#findings.length === 0,
      ledger: this.#expect.ledger,
      firstSequence: this.#first?.sequence ?? this.#expect.firstSequence,
      lastSequence: this.#last?.sequence ?? this.#expect.lastSequence,
      ...this.#counts,
      checkpointedThrough: this.#checkpointedThrough,
      findings: [...this.#findings],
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
