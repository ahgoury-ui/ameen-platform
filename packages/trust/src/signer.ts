/**
 * Signing for the ledger. The interface is asynchronous although the kernel's registry signs in
 * process today: a key service or hardware signer (WP16) answers later, and nothing stored changes
 * when one replaces the local signer, because every signature names its algorithm and key.
 */
import {
  COMPOSITE_SIGNATURE,
  ErrorCodes,
  PlatformError,
  SIGNATURE_ALGORITHMS,
  cryptoRegistry,
  type CompositeSignature,
  type CryptoRegistry,
  type PublicKeyRecord,
  type SignatureAlgorithm,
  type SigningKey,
  type VerifyKey,
} from '@ameen/kernel';
import type { LedgerSignature } from './format.js';

export interface LedgerSigner {
  /** Signs with the current key, or with every current key when there are several. Rejects when it cannot. */
  sign(message: string): Promise<LedgerSignature>;
  /** The public keys of everything this signer signs with now, and of earlier keys it still vouches for. */
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}

export interface LocalSignerOptions {
  /** Public keys of earlier signing keys, so that what they signed still verifies after a rotation. */
  readonly earlier?: readonly PublicKeyRecord[];
  readonly crypto?: CryptoRegistry;
}

/**
 * A signer whose keys are in this process. With one key, an Ed25519 key, it makes a plain
 * signature; with several (one per algorithm: Ed25519 and ML-DSA-65) a composite one. A signer
 * without an Ed25519 key is refused: see decision 0011.
 */
export function createLocalSigner(keys: readonly SigningKey[], options: LocalSignerOptions = {}): LedgerSigner {
  const crypto = options.crypto ?? cryptoRegistry;
  if (!Array.isArray(keys) || keys.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a signer needs at least one signing key');
  const own = (keys as readonly SigningKey[]).map((key) => crypto.exportPublicKey(crypto.publicKeyOf(key)));
  // Verification asks for an Ed25519 signature unless told otherwise: without one this signer's own ledger would not verify.
  if (!own.some((key) => key.alg === 'ed25519')) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a ledger signer needs an Ed25519 key; an ML-DSA-65 key is used together with it, not alone');
  }
  const published = Object.freeze([...own, ...(options.earlier ?? [])]);
  const [single] = keys as readonly SigningKey[];
  return Object.freeze({
    sign: async (message: string) => (keys.length === 1 && single ? crypto.sign(single, message) : crypto.signComposite(keys, message)),
    publicKeys: async () => published,
  });
}

/** The signing algorithms this runtime has, strongest set first: the classical one, and the post-quantum one where present. */
export function availableSigningAlgorithms(crypto: CryptoRegistry = cryptoRegistry): readonly SignatureAlgorithm[] {
  return SIGNATURE_ALGORITHMS.filter((alg) => crypto.isAvailable(alg));
}

export interface SignatureCheck {
  /** Algorithms that are required and must each be present and valid. */
  readonly require: readonly SignatureAlgorithm[];
  readonly crypto: CryptoRegistry;
}

/**
 * Throws unless the signature is valid under the trusted keys and carries every required algorithm.
 * Returns the components that could not be checked here because the runtime lacks their algorithm.
 */
export function checkSignature(signature: LedgerSignature, message: string, keys: readonly VerifyKey[], check: SignatureCheck): readonly string[] {
  const allow = SIGNATURE_ALGORITHMS;
  if ((signature as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE) {
    return check.crypto.verifyComposite(signature as CompositeSignature, message, keys, { require: check.require, allow }).unverified;
  }
  const plain = signature as Exclude<LedgerSignature, CompositeSignature>;
  check.crypto.verify(plain, message, keys, { allow });
  const missing = check.require.filter((alg) => alg !== plain.alg);
  if (missing.length > 0) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `a required ${missing.join(', ')} signature is missing`);
  return [];
}

/**
 * For what this ledger signed itself: throws unless the signature is valid under the keys. The
 * algorithm required is the one the signature states first; every other part that can be checked is checked too.
 */
export function checkOwnSignature(signature: LedgerSignature, message: string, keys: readonly VerifyKey[], crypto: CryptoRegistry): void {
  const composite = (signature as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE;
  const first = composite ? (signature as CompositeSignature).signatures?.[0]?.alg : (signature as { alg?: unknown } | null)?.alg;
  if (!(SIGNATURE_ALGORITHMS as readonly unknown[]).includes(first)) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, 'the signature names no signing algorithm');
  checkSignature(signature, message, keys, { require: [first as SignatureAlgorithm], crypto });
}

/** Imports trusted public keys. Only keys of the signing algorithms can vouch for a ledger. */
export function importVerifyKeys(crypto: CryptoRegistry, records: readonly PublicKeyRecord[]): VerifyKey[] {
  return records.map((record) => {
    if (!(SIGNATURE_ALGORITHMS as readonly string[]).includes(record?.alg)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a ledger is verified with keys of a signing algorithm');
    return crypto.importPublicKey(record as PublicKeyRecord<SignatureAlgorithm>);
  });
}
