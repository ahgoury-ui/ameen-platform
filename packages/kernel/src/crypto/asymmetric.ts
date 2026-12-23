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

export const MIN_RSA_BITS = 2048;
/** Larger keys are refused: verification cost grows with the square of the size, and the key is chosen by the other side. */
export const MAX_RSA_BITS = 8192;
const MIN_RSA_EXPONENT = 65_537n;
const MAX_RSA_EXPONENT = 0xffff_ffffn;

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

const FIXED_SIGNATURE_BYTES: Readonly<Record<string, number>> = { ed25519: 64, 'ml-dsa-65': 3309, ec: 64 };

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

/** Every registered algorithm has one signature length for a given key; anything else is refused before the runtime sees it. */
function signatureBytes(spec: AlgorithmSpec, key: KeyObject): number {
  if (spec.node === 'rsa') return Math.ceil((key.asymmetricKeyDetails?.modulusLength ?? 0) / 8);
  return FIXED_SIGNATURE_BYTES[spec.node] ?? -1;
}

/** `false` for a wrong signature and for one the runtime cannot even parse. */
export function rawVerify(spec: AlgorithmSpec, key: KeyObject, message: Uint8Array, signature: Uint8Array): boolean {
  if (signature.byteLength !== signatureBytes(spec, key)) return false;
  try {
    return nodeCrypto.verify(spec.verify?.digest ?? null, message, keyInput(spec, key), signature);
  } catch {
    return false;
  }
}

function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

/**
 * The one rule for RSA public keys, whatever form they arrived in. With an exponent of 1 the
 * "signature" is the padded message itself, and a small exponent invites forgery against lax
 * padding checks, so the exponent must be odd and at least 65537; it and the modulus are bounded
 * above because the cost of verifying grows with both.
 */
function assertRsaFits(details: nodeCrypto.AsymmetricKeyDetails): void {
  const bits = details.modulusLength ?? 0;
  if (bits < MIN_RSA_BITS || bits > MAX_RSA_BITS) throw invalid(`an RSA key must have ${MIN_RSA_BITS} to ${MAX_RSA_BITS} bits`);
  const exponent = details.publicExponent ?? 0n;
  if (exponent < MIN_RSA_EXPONENT || exponent > MAX_RSA_EXPONENT || exponent % 2n === 0n) {
    throw invalid('the RSA exponent must be odd, at least 65537 and below 2^32');
  }
}

/**
 * Ed25519 points of small order, in every encoding the runtime accepts or might. With such a public
 * key a fixed signature verifies for messages the key's holder never signed.
 */
const ZEROS = '00'.repeat(30);
const ONES = 'ff'.repeat(30);
const ORDER_8_A = '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc';
const ORDER_8_B = 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03';
const SMALL_ORDER_POINTS: ReadonlySet<string> = new Set([
  `01${ZEROS}00`, `01${ZEROS}80`, `00${ZEROS}00`, `00${ZEROS}80`,
  `ec${ONES}7f`, `ec${ONES}ff`, `ed${ONES}7f`, `ed${ONES}ff`, `ee${ONES}7f`, `ee${ONES}ff`,
  `${ORDER_8_A}05`, `${ORDER_8_A}85`, `${ORDER_8_B}7a`, `${ORDER_8_B}fa`,
]);

function assertEdwardsPointFits(key: KeyObject): void {
  const publicKey = key.type === 'private' ? nodeCrypto.createPublicKey(key) : key;
  const point = Buffer.from(String(publicKey.export({ format: 'jwk' })['x']), 'base64url').toString('hex');
  if (SMALL_ORDER_POINTS.has(point)) throw invalid('the Ed25519 public key is a point of small order');
}

/**
 * A key whose real type, curve or size differs from what its label promises is refused: the label
 * is what every later check trusts. So is a key that is of the right type but makes forgery easy.
 * Every import path, in every key format, ends here.
 */
export function assertKeyFits(key: KeyObject, alg: AsymmetricAlgorithm): void {
  const spec = ALGORITHMS[alg];
  const actual = key.asymmetricKeyType ?? 'unknown';
  if (actual !== spec.node) throw mismatch(alg, actual);
  const details = key.asymmetricKeyDetails ?? {};
  if (spec.node === 'rsa') assertRsaFits(details);
  if (spec.node === 'ed25519') assertEdwardsPointFits(key);
  if (spec.verify?.curve && details.namedCurve !== spec.verify.curve) throw mismatch(alg, `curve ${details.namedCurve ?? 'unknown'}`);
}
