/**
 * Public keys and algorithm names as identity providers publish them (JWK, RFC 7517; JWA, RFC 7518;
 * RFC 8037). Verification only: the platform checks tokens signed elsewhere and never signs with
 * these names. The JOSE name is translated here and nowhere else; stored values keep registry ids.
 */
import { createPublicKey, type KeyObject } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { mismatch, type VerificationAlgorithm } from './algorithms.js';
import { assertKeyFits } from './asymmetric.js';
import type { Availability } from './availability.js';
import { fromBase64Url } from './encoding.js';
import { publicKeyFrom, type KeyOptions, type PublicKey } from './keys.js';

export const JOSE_ALGORITHMS = Object.freeze({
  RS256: 'rsa-pkcs1-sha-256',
  PS256: 'rsa-pss-sha-256',
  ES256: 'ecdsa-p256-sha-256',
  EdDSA: 'ed25519',
} as const satisfies Record<string, VerificationAlgorithm>);

export type JoseAlgorithm = keyof typeof JOSE_ALGORITHMS;

/** The registry id for a JOSE `alg`. `none`, the HMAC names and anything else are `algorithm_unsupported`. */
export function fromJoseAlgorithm(name: unknown): VerificationAlgorithm {
  if (typeof name === 'string' && Object.hasOwn(JOSE_ALGORITHMS, name)) return JOSE_ALGORITHMS[name as JoseAlgorithm];
  throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'unsupported token signature algorithm');
}

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];
const MIN_RSA_BITS = 2048;
const MIN_RSA_EXPONENT = 65_537n;

interface Shape {
  readonly kty: string;
  readonly crv?: string;
  /** Member name and exact byte length; 0 for a length checked separately. */
  readonly members: readonly (readonly [name: string, bytes: number])[];
}

const SHAPES: Readonly<Record<JoseAlgorithm, Shape>> = {
  RS256: { kty: 'RSA', members: [['n', 0], ['e', 0]] },
  PS256: { kty: 'RSA', members: [['n', 0], ['e', 0]] },
  ES256: { kty: 'EC', crv: 'P-256', members: [['x', 32], ['y', 32]] },
  EdDSA: { kty: 'OKP', crv: 'Ed25519', members: [['x', 32]] },
};

function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `JWK: ${detail}`);
}

function bigEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

/** What the key says about its own use must agree with how it is about to be used. */
function checkDeclaredUse(jwk: Record<string, unknown>, joseAlg: JoseAlgorithm): void {
  if (PRIVATE_MEMBERS.some((member) => member in jwk)) throw invalid('contains private key material');
  if (jwk['alg'] !== undefined && jwk['alg'] !== joseAlg) throw mismatch(joseAlg, 'a key declared for another algorithm');
  if (jwk['use'] !== undefined && jwk['use'] !== 'sig') throw invalid('is not declared for signatures');
  const operations = jwk['key_ops'];
  if (operations !== undefined && !(Array.isArray(operations) && operations.includes('verify'))) throw invalid('is not declared for verification');
}

/** The public members only, each checked; nothing else from the input reaches the runtime's parser. */
function publicMembers(jwk: Record<string, unknown>, joseAlg: JoseAlgorithm): Record<string, string> {
  const shape = SHAPES[joseAlg];
  if (jwk['kty'] !== shape.kty) throw mismatch(joseAlg, 'a key of another type');
  if (shape.crv !== undefined && jwk['crv'] !== shape.crv) throw mismatch(joseAlg, 'a key on another curve');
  const members: Record<string, string> = { kty: shape.kty };
  if (shape.crv !== undefined) members['crv'] = shape.crv;
  for (const [name, length] of shape.members) {
    const bytes = fromBase64Url(jwk[name], `JWK ${name}`);
    if (bytes.length === 0 || (length !== 0 && bytes.length !== length)) throw invalid(`${name} has the wrong length`);
    members[name] = jwk[name] as string;
  }
  if (shape.kty === 'RSA') {
    const modulus = bigEndian(fromBase64Url(members['n'], 'JWK n'));
    const exponent = bigEndian(fromBase64Url(members['e'], 'JWK e'));
    if (modulus.toString(2).length < MIN_RSA_BITS) throw invalid(`an RSA key must have at least ${MIN_RSA_BITS} bits`);
    if (exponent < MIN_RSA_EXPONENT || exponent % 2n === 0n) throw invalid('the RSA exponent must be odd and at least 65537');
  }
  return members;
}

/**
 * Imports a public JWK for verifying under one JOSE algorithm, which the caller has already
 * accepted. Refused: a key of another type, curve or declared algorithm (`algorithm_mismatch`);
 * private material, a key not meant for signatures, RSA below 2048 bits, malformed members
 * (`validation_failed`). The key id is `options.kid`, else the JWK's `kid`, else derived from the key.
 */
export function importPublicJwk<J extends JoseAlgorithm>(
  availability: Availability,
  jwk: unknown,
  joseAlg: J,
  options: KeyOptions = {},
): PublicKey<(typeof JOSE_ALGORITHMS)[J]> {
  const alg = fromJoseAlgorithm(joseAlg) as (typeof JOSE_ALGORITHMS)[J];
  availability.ensure(alg);
  const prototype: unknown = typeof jwk === 'object' && jwk !== null ? Object.getPrototypeOf(jwk) : undefined;
  if (prototype !== Object.prototype && prototype !== null) throw invalid('must be a plain object');
  const record = jwk as Record<string, unknown>;
  checkDeclaredUse(record, joseAlg);
  const members = publicMembers(record, joseAlg);
  let key: KeyObject;
  try {
    key = createPublicKey({ key: members, format: 'jwk' });
  } catch (error) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'JWK: not a valid public key', { cause: error });
  }
  assertKeyFits(key, alg);
  const declared = record['kid'];
  if (declared !== undefined && typeof declared !== 'string') throw invalid('kid must be text');
  return publicKeyFrom(alg, options.kid ?? declared, key);
}
