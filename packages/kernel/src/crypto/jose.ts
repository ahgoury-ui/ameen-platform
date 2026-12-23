/**
 * Public keys and algorithm names as identity providers publish them (JWK, RFC 7517; JWA, RFC 7518;
 * RFC 8037). Verification only: the platform checks tokens signed elsewhere and never signs with
 * these names. The JOSE name is translated here and nowhere else; stored values keep registry ids.
 */
import { createPublicKey, type KeyObject } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { mismatch, type VerificationAlgorithm } from './algorithms.js';
import { MAX_RSA_BITS, assertKeyFits } from './asymmetric.js';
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
/** A published key has a dozen members at most, certificate chain included. */
const MAX_MEMBERS = 32;
const MAX_KEY_OPERATIONS = 16;
/** The longest modulus accepted, as text, with room for one leading zero byte some publishers add. */
const MAX_MODULUS_CHARS = Math.ceil(((MAX_RSA_BITS / 8 + 1) * 4) / 3);
/** An exponent below 2^32 is at most 4 bytes; room for leading zero bytes, which are refused later with the value. */
const MAX_EXPONENT_CHARS = 8;

interface Shape {
  readonly kty: string;
  readonly crv?: string;
  /** Member name and the greatest length of its text; `bytes` is its exact decoded length, where it has one. */
  readonly members: readonly { readonly name: string; readonly maxChars: number; readonly bytes?: number }[];
}

const RSA_SHAPE: Shape = { kty: 'RSA', members: [{ name: 'n', maxChars: MAX_MODULUS_CHARS }, { name: 'e', maxChars: MAX_EXPONENT_CHARS }] };
const COORDINATE = { maxChars: 43, bytes: 32 };

const SHAPES: Readonly<Record<JoseAlgorithm, Shape>> = {
  RS256: RSA_SHAPE,
  PS256: RSA_SHAPE,
  ES256: { kty: 'EC', crv: 'P-256', members: [{ name: 'x', ...COORDINATE }, { name: 'y', ...COORDINATE }] },
  EdDSA: { kty: 'OKP', crv: 'Ed25519', members: [{ name: 'x', ...COORDINATE }] },
};

function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, `JWK: ${detail}`);
}

/** What the key says about its own use must agree with how it is about to be used. */
function checkDeclaredUse(jwk: Record<string, unknown>, joseAlg: JoseAlgorithm): void {
  if (Object.keys(jwk).length > MAX_MEMBERS) throw invalid(`has more than ${MAX_MEMBERS} members`);
  if (PRIVATE_MEMBERS.some((member) => member in jwk)) throw invalid('contains private key material');
  if (jwk['alg'] !== undefined && jwk['alg'] !== joseAlg) throw mismatch(joseAlg, 'a key declared for another algorithm');
  if (jwk['use'] !== undefined && jwk['use'] !== 'sig') throw invalid('is not declared for signatures');
  const operations: unknown = jwk['key_ops'];
  if (operations === undefined) return;
  if (!Array.isArray(operations) || operations.length > MAX_KEY_OPERATIONS || operations.some((operation) => typeof operation !== 'string')) {
    throw invalid('key_ops must be a short list of names');
  }
  if (!operations.includes('verify')) throw invalid('is not declared for verification');
}

/**
 * The public members only, each within its length limit before it is decoded; nothing else from the
 * input reaches the runtime's parser. Sizes and the RSA exponent are judged on the parsed key, by
 * the same check as for every other key format.
 */
function publicMembers(jwk: Record<string, unknown>, joseAlg: JoseAlgorithm): Record<string, string> {
  const shape = SHAPES[joseAlg];
  if (jwk['kty'] !== shape.kty) throw mismatch(joseAlg, 'a key of another type');
  if (shape.crv !== undefined && jwk['crv'] !== shape.crv) throw mismatch(joseAlg, 'a key on another curve');
  const members: Record<string, string> = { kty: shape.kty };
  if (shape.crv !== undefined) members['crv'] = shape.crv;
  for (const { name, maxChars, bytes } of shape.members) {
    const decoded = fromBase64Url(jwk[name], `JWK ${name}`, maxChars);
    if (decoded.length === 0 || (bytes !== undefined && decoded.length !== bytes)) throw invalid(`${name} has the wrong length`);
    members[name] = jwk[name] as string;
  }
  return members;
}

/**
 * Imports a public JWK for verifying under one JOSE algorithm, which the caller has already
 * accepted. Refused: a key of another type, curve or declared algorithm (`algorithm_mismatch`);
 * private material, a key not meant for signatures, RSA outside 2048 to 8192 bits or with an
 * exponent that is even, below 65537 or above 2^32, an Ed25519 point of small order, malformed or
 * oversized members (`validation_failed`). The key id is `options.kid`, else the JWK's `kid`, else derived from the key.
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
  return publicKeyFrom(alg, options.kid === undefined ? record['kid'] : options.kid, key);
}
