import type { SignatureAlgorithm } from '../crypto/algorithms.js';
import type { CompositeSignature, PublicKeyRecord, Signature } from '../crypto/values.js';

/** Names one signing key: ids are unique within an algorithm, so both are needed. */
export interface SigningKeyRef {
  readonly alg: SignatureAlgorithm;
  readonly kid: string;
}

/**
 * A public key that signs, or signed, for the platform, with the time it is valid for. A signature
 * under it counts only for a statement whose own time lies from `notBefore` on and before
 * `notAfter`. Without either the key has no such bound, as every key had before keys had a time.
 */
export interface SigningKeyRecord extends PublicKeyRecord<SignatureAlgorithm> {
  readonly kid: string;
  /** An ISO time in UTC with milliseconds or without, such as `2027-01-05T00:00:00Z`. */
  readonly notBefore?: string;
  readonly notAfter?: string;
}

export interface SigningKeys {
  /** Keys the service can sign with, newest first. Which of them signs at a moment follows from their times. */
  readonly signing: readonly SigningKeyRecord[];
  /** Keys it no longer signs with and still vouches for: what they signed in their time goes on verifying. */
  readonly earlier: readonly SigningKeyRecord[];
}

/**
 * Holds the keys the platform signs with and never gives them out: checkpoints of the ledgers,
 * receipts, and what leaves the platform signed. It signs with the keys it is asked for, one per
 * algorithm: with one a plain signature, with several a composite one (decision 0005).
 *
 * Failures: `credential_missing` when a key that was asked for is not there, `unavailable` when the
 * service does not answer. No error holds key material. Whoever calls it checks the answer under
 * the public keys before anything is stored with it, so a wrong answer signs nothing.
 */
export interface SigningServicePort {
  keys(): Promise<SigningKeys>;
  sign(keys: readonly SigningKeyRef[], message: string): Promise<Signature | CompositeSignature>;
}
