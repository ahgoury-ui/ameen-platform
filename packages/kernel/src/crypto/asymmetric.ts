/**
 * The runtime calls for key pairs: generation, raw signing and verification, and the check that a
 * key really is what its label says. Kernel-internal.
 */
import * as nodeCrypto from 'node:crypto';
import { ALGORITHMS, mismatch, type AlgorithmSpec, type AsymmetricAlgorithm } from './algorithms.js';
import { ErrorCodes, PlatformError } from '../errors.js';

type KeyObject = nodeCrypto.KeyObject;
export interface NodeKeyPair {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
}

const MIN_RSA_BITS = 2048;

/** `encapsulate` and `decapsulate` are absent from older runtimes, so they are looked up, not imported by name. */
export interface KemFunctions {
  encapsulate(key: KeyObject): { sharedKey: Uint8Array; ciphertext: Uint8Array };
  decapsulate(key: KeyObject, ciphertext: Uint8Array): Uint8Array;
}

export function kemFunctions(): KemFunctions {
  const candidate = nodeCrypto as unknown as Partial<KemFunctions>;
  if (typeof candidate.encapsulate !== 'function' || typeof candidate.decapsulate !== 'function') {
    throw new Error('the runtime has no key encapsulation functions');
  }
  return { encapsulate: candidate.encapsulate, decapsulate: candidate.decapsulate };
}

export function generatePair(spec: AlgorithmSpec): NodeKeyPair {
  const generate = nodeCrypto.generateKeyPairSync as (type: string, options?: object) => NodeKeyPair;
  if (spec.node === 'rsa') return generate('rsa', { modulusLength: MIN_RSA_BITS });
  if (spec.node === 'ec') return generate('ec', { namedCurve: spec.verify?.curve });
  return generate(spec.node);
}

function keyInput(spec: AlgorithmSpec, key: KeyObject): KeyObject | nodeCrypto.VerifyKeyObjectInput {
  if (spec.verify?.padding === 'pkcs1') return { key, padding: nodeCrypto.constants.RSA_PKCS1_PADDING };
  if (spec.verify?.padding === 'pss') {
    // The salt is as long as the digest, as RFC 7518 section 3.5 requires. No other length is accepted.
    return { key, padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: spec.outputBytes ?? 32 };
  }
  // ECDSA values are r||s of fixed length, as in RFC 7518 section 3.4, never DER.
  if (spec.verify?.curve) return { key, dsaEncoding: 'ieee-p1363' };
  return key;
}

export function rawSign(spec: AlgorithmSpec, key: KeyObject, message: Uint8Array): Buffer {
  return nodeCrypto.sign(spec.verify?.digest ?? null, message, keyInput(spec, key) as nodeCrypto.SignKeyObjectInput);
}

/** `false` for a wrong signature and for one the runtime cannot even parse. */
export function rawVerify(spec: AlgorithmSpec, key: KeyObject, message: Uint8Array, signature: Uint8Array): boolean {
  try {
    return nodeCrypto.verify(spec.verify?.digest ?? null, message, keyInput(spec, key), signature);
  } catch {
    return false;
  }
}

/**
 * A key whose real type, curve or size differs from what its label promises is refused: the label
 * is what every later check trusts.
 */
export function assertKeyFits(key: KeyObject, alg: AsymmetricAlgorithm): void {
  const spec = ALGORITHMS[alg];
  const actual = key.asymmetricKeyType ?? 'unknown';
  if (actual !== spec.node) throw mismatch(alg, actual);
  const details = key.asymmetricKeyDetails ?? {};
  if (spec.node === 'rsa' && (details.modulusLength ?? 0) < MIN_RSA_BITS) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `an RSA key must have at least ${MIN_RSA_BITS} bits`);
  }
  if (spec.verify?.curve && details.namedCurve !== spec.verify.curve) throw mismatch(alg, `curve ${details.namedCurve ?? 'unknown'}`);
}
