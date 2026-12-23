/**
 * Every algorithm the registry knows, by stable identifier. An identifier is stored beside every
 * value it produced, so its meaning never changes: a new algorithm gets a new identifier and a new
 * row, and old values keep verifying as before. Removing a row makes old values unverifiable; mark
 * an algorithm unwanted with an allow-list instead.
 */
import { ErrorCodes, PlatformError } from '../errors.js';

export const HASH_ALGORITHMS = Object.freeze(['sha-256', 'sha-512', 'sha3-256', 'sha3-512'] as const);
export const MAC_ALGORITHMS = Object.freeze(['hmac-sha-256', 'hmac-sha-512'] as const);
export const KDF_ALGORITHMS = Object.freeze(['hkdf-sha-256', 'hkdf-sha-512'] as const);
export const SIGNATURE_ALGORITHMS = Object.freeze(['ed25519', 'ml-dsa-65'] as const);
export const AEAD_ALGORITHMS = Object.freeze(['aes-256-gcm', 'chacha20-poly1305'] as const);
export const KEM_ALGORITHMS = Object.freeze(['ml-kem-768'] as const);

export type HashAlgorithm = (typeof HASH_ALGORITHMS)[number];
export type MacAlgorithm = (typeof MAC_ALGORITHMS)[number];
export type KdfAlgorithm = (typeof KDF_ALGORITHMS)[number];
export type SignatureAlgorithm = (typeof SIGNATURE_ALGORITHMS)[number];
export type AeadAlgorithm = (typeof AEAD_ALGORITHMS)[number];
export type KemAlgorithm = (typeof KEM_ALGORITHMS)[number];

export type AlgorithmKind = 'hash' | 'mac' | 'kdf' | 'signature' | 'aead' | 'kem';
export type AlgorithmId = HashAlgorithm | MacAlgorithm | KdfAlgorithm | SignatureAlgorithm | AeadAlgorithm | KemAlgorithm;
export type AsymmetricAlgorithm = SignatureAlgorithm | KemAlgorithm;
export type SecretKeyAlgorithm = AeadAlgorithm | MacAlgorithm | KdfAlgorithm;

/** The format identifier of a composite signature. */
export const COMPOSITE_SIGNATURE = 'composite-v1';

export interface AlgorithmSpec {
  readonly kind: AlgorithmKind;
  /** The runtime's name for the primitive: a digest, a cipher or a key type. */
  readonly node: string;
  readonly postQuantum: boolean;
  /** Length in bytes of a digest, a MAC tag, or the hash underlying a KDF. */
  readonly outputBytes?: number;
  /** Secret keys: the length generated, and the lengths accepted on import. */
  readonly key?: { readonly generate: number; readonly min: number; readonly max: number };
}

const spec = (kind: AlgorithmKind, node: string, extra: Partial<AlgorithmSpec> = {}): AlgorithmSpec =>
  Object.freeze({ kind, node, postQuantum: false, ...extra });
const flexibleKey = (generate: number) => ({ generate, min: 16, max: 1024 });
const fixedKey = { generate: 32, min: 32, max: 32 };

export const ALGORITHMS: Readonly<Record<AlgorithmId, AlgorithmSpec>> = Object.freeze({
  'sha-256': spec('hash', 'sha256', { outputBytes: 32 }),
  'sha-512': spec('hash', 'sha512', { outputBytes: 64 }),
  'sha3-256': spec('hash', 'sha3-256', { outputBytes: 32 }),
  'sha3-512': spec('hash', 'sha3-512', { outputBytes: 64 }),
  'hmac-sha-256': spec('mac', 'sha256', { outputBytes: 32, key: flexibleKey(32) }),
  'hmac-sha-512': spec('mac', 'sha512', { outputBytes: 64, key: flexibleKey(64) }),
  'hkdf-sha-256': spec('kdf', 'sha256', { outputBytes: 32, key: flexibleKey(32) }),
  'hkdf-sha-512': spec('kdf', 'sha512', { outputBytes: 64, key: flexibleKey(64) }),
  ed25519: spec('signature', 'ed25519'),
  'ml-dsa-65': spec('signature', 'ml-dsa-65', { postQuantum: true }),
  'aes-256-gcm': spec('aead', 'aes-256-gcm', { key: fixedKey }),
  'chacha20-poly1305': spec('aead', 'chacha20-poly1305', { key: fixedKey }),
  'ml-kem-768': spec('kem', 'ml-kem-768', { postQuantum: true }),
});

export const ALGORITHM_IDS = Object.freeze(Object.keys(ALGORITHMS) as AlgorithmId[]);

export function isAlgorithmId(value: unknown): value is AlgorithmId {
  return typeof value === 'string' && Object.hasOwn(ALGORITHMS, value);
}

/** The spec of a known algorithm of the given kind; `algorithm_unsupported` for anything else. */
export function specOf(kind: AlgorithmKind, alg: unknown): AlgorithmSpec {
  if (isAlgorithmId(alg) && ALGORITHMS[alg].kind === kind) return ALGORITHMS[alg];
  throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, `unknown ${kind} algorithm: ${describe(alg)}`);
}

/** A caller's allow-list: a value whose algorithm is registered but not listed is refused. */
export function assertAllowed(alg: string, allow: readonly string[] | undefined): void {
  if (allow !== undefined && !allow.includes(alg)) {
    throw new PlatformError(ErrorCodes.ALGORITHM_NOT_ALLOWED, `${alg} is not in the accepted algorithms (${allow.join(', ') || 'none'})`);
  }
}

export function mismatch(expected: string, actual: string): PlatformError {
  return new PlatformError(ErrorCodes.ALGORITHM_MISMATCH, `value or operation is ${expected} but the key is for ${actual}`);
}

/** Untrusted text, made safe to put in an internal error message. */
function describe(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value.slice(0, 40)) : typeof value;
}
