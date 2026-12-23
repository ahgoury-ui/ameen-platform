/**
 * The stored forms of cryptographic values. Each is a plain JSON object that names its algorithm
 * (and key, where one is involved); binary fields are unpadded base64url. These shapes are a
 * storage contract: fields are added only as optional, never renamed or removed.
 */
import { ErrorCodes, PlatformError } from '../errors.js';
import type { AeadAlgorithm, AsymmetricAlgorithm, COMPOSITE_SIGNATURE, HashAlgorithm, KemAlgorithm, KeyPairAlgorithm, MacAlgorithm, VerificationAlgorithm } from './algorithms.js';
import { fromBase64Url } from './encoding.js';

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

const KEY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export function assertKeyId(kid: unknown): asserts kid is string {
  if (typeof kid !== 'string' || !KEY_ID_PATTERN.test(kid)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'key id must be 1 to 128 letters, digits or . _ : -');
  }
}

export interface ReadValue<F extends string> {
  readonly alg: string;
  readonly kid: string;
  readonly bytes: Readonly<Record<F, Buffer>>;
}

/**
 * Checks the shape of an untrusted value and decodes its binary fields. The algorithm is returned
 * as text: whether it is known, allowed and available is decided by the caller, in that order.
 */
export function readValue<F extends string>(value: unknown, label: string, fields: readonly F[], hasKeyId: boolean): ReadValue<F> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const alg = record['alg'];
  if (typeof alg !== 'string') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `${label} must name its algorithm`);
  if (hasKeyId) assertKeyId(record['kid']);
  const bytes = {} as Record<F, Buffer>;
  for (const field of fields) bytes[field] = fromBase64Url(record[field], `${label} ${field}`);
  return { alg, kid: hasKeyId ? (record['kid'] as string) : '', bytes };
}
