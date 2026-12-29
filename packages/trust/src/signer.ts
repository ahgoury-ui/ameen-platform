/**
 * Signing for the ledger. The interface is asynchronous: a key service or a hardware signer answers
 * later (`createServiceSigner`), and nothing stored changes when one replaces the keys in this
 * process, because every signature names its algorithm and key. See decisions 0011 and 0118.
 */
import {
  COMPOSITE_SIGNATURE,
  ErrorCodes,
  PlatformError,
  SIGNATURE_ALGORITHMS,
  createLocalSigningService,
  cryptoRegistry,
  type CompositeSignature,
  type CryptoRegistry,
  type PublicKeyRecord,
  type SignatureAlgorithm,
  type SigningKey,
  type SigningKeyRecord,
  type VerifyKey,
} from '@ameen/kernel';
import type { LedgerSignature } from './format.js';
import { assertValidAt, keepSpan, validUntil } from './key-validity.js';
import { createServiceSigner } from './service-signer.js';

export interface LedgerSigner {
  /**
   * Signs with the key that is valid at `at`, or with every such key when there is one of each
   * algorithm. `at` is the time the signed statement itself names, which is the time a verifier
   * holds the key against; without it, now. Rejects when it cannot sign.
   */
  sign(message: string, at?: string): Promise<LedgerSignature>;
  /** The public keys of everything this signer signs with, and of earlier keys it still vouches for, each with its time of validity where it has one. */
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}

export interface LocalSignerOptions {
  /** Public keys of earlier signing keys, so that what they signed still verifies after a rotation. */
  readonly earlier?: readonly PublicKeyRecord[];
  readonly crypto?: CryptoRegistry;
}

/**
 * A signer whose keys are in this process and have no time of validity. With one key, an Ed25519
 * key, it makes a plain signature; with several (one per algorithm: Ed25519 and ML-DSA-65) a
 * composite one. A signer without an Ed25519 key is refused: see decision 0011.
 */
export function createLocalSigner(keys: readonly SigningKey[], options: LocalSignerOptions = {}): LedgerSigner {
  const crypto = options.crypto ?? cryptoRegistry;
  if (!Array.isArray(keys) || keys.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a signer needs at least one signing key');
  // Verification asks for an Ed25519 signature unless told otherwise: without one this signer's own ledger would not verify.
  if (!(keys as readonly SigningKey[]).some((key) => key.alg === 'ed25519')) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a ledger signer needs an Ed25519 key; an ML-DSA-65 key is used together with it, not alone');
  }
  if (new Set(keys.map((key) => key.alg)).size !== keys.length) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a signer in this process takes one key per algorithm');
  const service = createLocalSigningService((keys as readonly SigningKey[]).map((key) => ({ key })), { earlier: (options.earlier ?? []) as readonly SigningKeyRecord[], crypto });
  return createServiceSigner(service, { crypto });
}

/** The signing algorithms this runtime has, strongest set first: the classical one, and the post-quantum one where present. */
export function availableSigningAlgorithms(crypto: CryptoRegistry = cryptoRegistry): readonly SignatureAlgorithm[] {
  return SIGNATURE_ALGORITHMS.filter((alg) => crypto.isAvailable(alg));
}

export interface SignatureCheck {
  /** Algorithms that are required and must each be present and valid. */
  readonly require: readonly SignatureAlgorithm[];
  readonly crypto: CryptoRegistry;
  /** The time the signed statement names. A key that has a time of validity must have been valid then; without this, such a key verifies nothing. */
  readonly at?: unknown;
}

/** The trusted keys a signature was made with: those of its parts that name one of them. */
function keysUsed(signature: LedgerSignature, keys: readonly VerifyKey[]): VerifyKey[] {
  const parts = (signature as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE ? (signature as CompositeSignature).signatures : [signature as { alg: string; kid: string }];
  return parts.flatMap((part) => keys.filter((key) => key.alg === part.alg && key.kid === part.kid));
}

/** The moment from which nothing signed under the keys of this signature counts any more; infinite when they have no such time. */
export function signedUntil(signature: LedgerSignature, keys: readonly VerifyKey[]): number {
  return validUntil(keysUsed(signature, keys));
}

/**
 * Throws unless the signature is valid under the trusted keys, carries every required algorithm,
 * and each key was valid at the time the statement names (decision 0118).
 * Returns the components that could not be checked here because the runtime lacks their algorithm.
 */
export function checkSignature(signature: LedgerSignature, message: string, keys: readonly VerifyKey[], check: SignatureCheck): readonly string[] {
  const allow = SIGNATURE_ALGORITHMS;
  let unverified: readonly string[] = [];
  if ((signature as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE) {
    unverified = check.crypto.verifyComposite(signature as CompositeSignature, message, keys, { require: check.require, allow }).unverified;
  } else {
    const plain = signature as Exclude<LedgerSignature, CompositeSignature>;
    check.crypto.verify(plain, message, keys, { allow });
    const missing = check.require.filter((alg) => alg !== plain.alg);
    if (missing.length > 0) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `a required ${missing.join(', ')} signature is missing`);
  }
  assertValidAt(keysUsed(signature, keys).filter((key) => !unverified.includes(key.alg)), check.at);
  return unverified;
}

/**
 * For what this ledger signed itself: throws unless the signature is valid under the keys. The
 * algorithm required is the one the signature states first; every other part that can be checked is checked too.
 */
export function checkOwnSignature(signature: LedgerSignature, message: string, keys: readonly VerifyKey[], crypto: CryptoRegistry, at?: unknown): void {
  const composite = (signature as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE;
  const first = composite ? (signature as CompositeSignature).signatures?.[0]?.alg : (signature as { alg?: unknown } | null)?.alg;
  if (!(SIGNATURE_ALGORITHMS as readonly unknown[]).includes(first)) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, 'the signature names no signing algorithm');
  checkSignature(signature, message, keys, { require: [first as SignatureAlgorithm], crypto, at });
}

/** Imports trusted public keys, each with its time of validity where it has one. Only keys of the signing algorithms can vouch for a ledger; those of an algorithm this runtime lacks are left out. */
export function importVerifyKeys(crypto: CryptoRegistry, records: readonly PublicKeyRecord[]): VerifyKey[] {
  return records.flatMap((record) => {
    if (!(SIGNATURE_ALGORITHMS as readonly string[]).includes(record?.alg)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a ledger is verified with keys of a signing algorithm');
    // A key of an algorithm this runtime lacks checks nothing here. A part signed with it is reported as not checked, or refused where it is required.
    if (!crypto.isAvailable(record.alg)) return [];
    const key = crypto.importPublicKey(record as PublicKeyRecord<SignatureAlgorithm>);
    keepSpan(key, record as SigningKeyRecord);
    return [key];
  });
}
