/**
 * The stored forms of cryptographic values. Each is a plain JSON object that names its algorithm
 * (and key, where one is involved); binary fields are unpadded base64url. These shapes are a
 * storage contract: fields are added only as optional, never renamed or removed.
 */
import { ErrorCodes, PlatformError } from '../errors.js';
import type { AeadAlgorithm, AsymmetricAlgorithm, COMPOSITE_SIGNATURE, HashAlgorithm, KemAlgorithm, KeyPairAlgorithm, MacAlgorithm, VerificationAlgorithm } from './algorithms.js';
import { MAX_FIELD_CHARS, fromBase64Url } from './encoding.js';

export interface Digest {
  readonly alg: HashAlgorithm;
  readonly value: string;
}

export interface MacTag {
  readonly alg: MacAlgorithm;
  readonly kid: string;
  readonly value: string;
}

export interface Signature<A extends VerificationAlgorithm = VerificationAlgorithm> {
  readonly alg: A;
  readonly kid: string;
  readonly value: string;
}

/** Several signatures over one message, one per algorithm, each bound to the set of algorithms used. */
export interface CompositeSignature {
  readonly alg: typeof COMPOSITE_SIGNATURE;
  readonly signatures: readonly Signature[];
}

export interface Ciphertext {
  readonly alg: AeadAlgorithm;
  readonly kid: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
}

/** What the sender of a KEM exchange transmits. The shared secret is never part of it. */
export interface Encapsulation {
  readonly alg: KemAlgorithm;
  readonly kid: string;
  readonly ciphertext: string;
}

/** A public key in SubjectPublicKeyInfo (DER) form. Without `kid`, the id is derived from the key. */
export interface PublicKeyRecord<A extends AsymmetricAlgorithm = AsymmetricAlgorithm> {
  readonly alg: A;
  readonly kid?: string;
  readonly spki: string;
}

/** A private key in PKCS #8 (DER) form. This is secret material: keep it behind a `SecretsPort`. */
export interface PrivateKeyRecord<A extends KeyPairAlgorithm = KeyPairAlgorithm> {
  readonly alg: A;
  readonly kid?: string;
  readonly pkcs8: string;
}

const OWN_KEY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_FOREIGN_KEY_ID_CHARS = 256;
// Control characters (C0, DEL, C1) and the line and paragraph separators.
const UNPRINTABLE_PATTERN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const MAX_ALGORITHM_CHARS = 64;

/** The id of a key the platform holds itself: a secret key or a key pair. A short, plain alphabet. */
export function assertKeyId(kid: unknown): asserts kid is string {
  if (typeof kid !== 'string' || !OWN_KEY_ID_PATTERN.test(kid)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'key id must be 1 to 128 letters, digits or . _ : -');
  }
}

/**
 * The id of a public key someone else issued, and of a signature that names one. Publishers choose
 * these freely (RFC 7517 allows any text), so the rule is only what keeps an id unambiguous where it
 * is stored and compared: 1 to 256 characters, no control characters, well-formed Unicode. Ids are
 * compared exactly, character for character, with no normalisation. An id is never put into a
 * delimited text form: stored values carry it as a JSON string.
 */
export function assertForeignKeyId(kid: unknown): asserts kid is string {
  if (typeof kid !== 'string' || kid.length === 0 || kid.length > MAX_FOREIGN_KEY_ID_CHARS || UNPRINTABLE_PATTERN.test(kid) || !kid.isWellFormed()) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'key id must be 1 to 256 characters of well-formed text without control characters');
  }
}

export interface ReadValue<F extends string> {
  readonly alg: string;
  readonly kid: string;
  readonly bytes: Readonly<Record<F, Buffer>>;
}

/** Whose key a value names: one of the platform's (`own`), one someone else issued (`any`), or no key. */
export type KeyIdRule = 'own' | 'any' | 'none';

/**
 * Checks the shape of an untrusted value and decodes its binary fields, each within a length limit
 * (one number for all fields, or one per field). The algorithm is returned as text: whether it is
 * known, allowed and available is decided by the caller, in that order.
 */
export function readValue<F extends string>(
  value: unknown,
  label: string,
  fields: readonly F[],
  keyId: KeyIdRule,
  maxChars: number | Readonly<Record<F, number>> = MAX_FIELD_CHARS,
): ReadValue<F> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const alg = record['alg'];
  if (typeof alg !== 'string' || alg.length > MAX_ALGORITHM_CHARS) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} must name its algorithm`);
  if (keyId === 'own') assertKeyId(record['kid']);
  if (keyId === 'any') assertForeignKeyId(record['kid']);
  const bytes = {} as Record<F, Buffer>;
  for (const field of fields) {
    bytes[field] = fromBase64Url(record[field], `${label} ${field}`, typeof maxChars === 'number' ? maxChars : maxChars[field]);
  }
  return { alg, kid: keyId === 'none' ? '' : (record['kid'] as string), bytes };
}
