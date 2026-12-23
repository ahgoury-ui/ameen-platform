/**
 * Keys. A key object belongs to exactly one algorithm and has an id; its material is in a private
 * field and never appears in JSON, logs or inspection. Keys are made only by this module.
 */
import { createHash, createPrivateKey, createPublicKey, createSecretKey, randomBytes, type KeyObject } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { ALGORITHMS, isAlgorithmId, mismatch, specOf, type AlgorithmKind, type AsymmetricAlgorithm, type SecretKeyAlgorithm } from './algorithms.js';
import { generatePair, type Availability } from './availability.js';
import { fromBase64Url, toBase64Url, toBytes } from './encoding.js';
import { assertKeyId, type PrivateKeyRecord, type PublicKeyRecord } from './values.js';

const MINT = Symbol('mint');
type Role = 'secret' | 'private' | 'public';

function guard(token: symbol): void {
  if (token !== MINT) throw invalid('a key cannot be constructed directly');
}

function invalid(detail: string, cause?: unknown): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail, cause === undefined ? {} : { cause });
}

abstract class Key<A extends string> {
  readonly alg: A;
  readonly kid: string;

  protected constructor(token: symbol, alg: A, kid: string) {
    guard(token);
    this.alg = alg;
    this.kid = kid;
  }

  /** Only the public facts. The material is not reachable from here. */
  toJSON(): { alg: A; kid: string } {
    return { alg: this.alg, kid: this.kid };
  }
}

let newSecretKey: <A extends SecretKeyAlgorithm>(alg: A, kid: string, key: KeyObject) => SecretKey<A>;
let secretMaterial: (key: unknown) => KeyObject | undefined;

/** A symmetric key for one AEAD, MAC or KDF algorithm. */
export class SecretKey<A extends SecretKeyAlgorithm = SecretKeyAlgorithm> extends Key<A> {
  readonly #secret: KeyObject;

  private constructor(token: symbol, alg: A, kid: string, key: KeyObject) {
    super(token, alg, kid);
    this.#secret = key;
    Object.freeze(this);
  }

  static {
    newSecretKey = (alg, kid, key) => new SecretKey(MINT, alg, kid, key);
    secretMaterial = (key) => (typeof key === 'object' && key !== null && #secret in key ? key.#secret : undefined);
  }
}

let newPrivateKey: <A extends AsymmetricAlgorithm>(alg: A, kid: string, key: KeyObject) => PrivateKey<A>;
let privateMaterial: (key: unknown) => KeyObject | undefined;

/** The private half of a signature or KEM key pair. */
export class PrivateKey<A extends AsymmetricAlgorithm = AsymmetricAlgorithm> extends Key<A> {
  readonly #private: KeyObject;

  private constructor(token: symbol, alg: A, kid: string, key: KeyObject) {
    super(token, alg, kid);
    this.#private = key;
    Object.freeze(this);
  }

  static {
    newPrivateKey = (alg, kid, key) => new PrivateKey(MINT, alg, kid, key);
    privateMaterial = (key) => (typeof key === 'object' && key !== null && #private in key ? key.#private : undefined);
  }
}

let newPublicKey: <A extends AsymmetricAlgorithm>(alg: A, kid: string, key: KeyObject) => PublicKey<A>;
let publicMaterial: (key: unknown) => KeyObject | undefined;

/** The public half of a signature or KEM key pair. */
export class PublicKey<A extends AsymmetricAlgorithm = AsymmetricAlgorithm> extends Key<A> {
  readonly #public: KeyObject;

  private constructor(token: symbol, alg: A, kid: string, key: KeyObject) {
    super(token, alg, kid);
    this.#public = key;
    Object.freeze(this);
  }

  static {
    newPublicKey = (alg, kid, key) => new PublicKey(MINT, alg, kid, key);
    publicMaterial = (key) => (typeof key === 'object' && key !== null && #public in key ? key.#public : undefined);
  }
}

function materialOf(key: unknown, role: Role): KeyObject | undefined {
  if (role === 'secret') return secretMaterial(key);
  return role === 'private' ? privateMaterial(key) : publicMaterial(key);
}

export interface KeyPair<A extends AsymmetricAlgorithm> {
  readonly privateKey: PrivateKey<A>;
  readonly publicKey: PublicKey<A>;
}

export interface KeyOptions {
  /** The key id. Defaults to a random id for secret keys and to a digest of the public key for key pairs. */
  readonly kid?: string;
}

/**
 * Kernel-internal: the runtime key behind a key object, after checking that it is a real key of the
 * right role and that its algorithm is of the kind the operation needs.
 */
export function keyMaterial(key: unknown, role: Role, kind: AlgorithmKind, operation: string): KeyObject {
  const material = materialOf(key, role);
  if (!material) throw invalid(`${operation} needs a ${role} key made by the crypto registry`);
  const alg = (key as Key<string>).alg;
  if (!isAlgorithmId(alg) || ALGORITHMS[alg].kind !== kind) throw mismatch(`a ${kind} operation`, alg);
  return material;
}

/** Kernel-internal. */
export function makeSecretKey<A extends SecretKeyAlgorithm>(alg: A, kid: string | undefined, bytes: Uint8Array): SecretKey<A> {
  const rules = ALGORITHMS[alg].key;
  if (!rules || bytes.byteLength < rules.min || bytes.byteLength > rules.max) {
    throw invalid(`a ${alg} key must be ${rules?.min === rules?.max ? rules?.min : `${rules?.min} to ${rules?.max}`} bytes`);
  }
  const id = kid ?? toBase64Url(randomBytes(12));
  assertKeyId(id);
  return newSecretKey(alg, id, createSecretKey(bytes));
}

function secretSpec(alg: unknown, availability: Availability): void {
  if (!isAlgorithmId(alg) || ALGORITHMS[alg].key === undefined) {
    throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'unknown secret-key algorithm');
  }
  availability.ensure(alg);
}

export function generateSecretKey<A extends SecretKeyAlgorithm>(availability: Availability, alg: A, options: KeyOptions = {}): SecretKey<A> {
  secretSpec(alg, availability);
  return makeSecretKey(alg, options.kid, randomBytes(ALGORITHMS[alg].key?.generate ?? 32));
}

export function importSecretKey<A extends SecretKeyAlgorithm>(
  availability: Availability,
  input: { readonly alg: A; readonly kid?: string; readonly bytes: Uint8Array },
): SecretKey<A> {
  secretSpec(input.alg, availability);
  if (!(input.bytes instanceof Uint8Array)) throw invalid('key bytes must be a Uint8Array');
  return makeSecretKey(input.alg, input.kid, input.bytes);
}

/** The raw key. This is secret material: wrap it or hand it to a `SecretsPort` adapter, nothing else. */
export function exportSecretKey(key: SecretKey): Uint8Array {
  const material = materialOf(key, 'secret');
  if (!material) throw invalid('not a secret key made by the crypto registry');
  return toBytes(material.export());
}

function derivedKeyId(publicKey: KeyObject): string {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return toBase64Url(createHash('sha256').update(spki).digest().subarray(0, 16));
}

function asymmetricSpec(alg: unknown, availability: Availability, kind?: 'signature' | 'kem'): asserts alg is AsymmetricAlgorithm {
  const known = isAlgorithmId(alg) && (ALGORITHMS[alg].kind === 'signature' || ALGORITHMS[alg].kind === 'kem');
  if (!known) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'unknown key-pair algorithm');
  if (kind) specOf(kind, alg);
  availability.ensure(alg);
}

function pairFrom<A extends AsymmetricAlgorithm>(alg: A, kid: string | undefined, privateKey: KeyObject, publicKey: KeyObject): KeyPair<A> {
  const id = kid ?? derivedKeyId(publicKey);
  assertKeyId(id);
  return { privateKey: newPrivateKey(alg, id, privateKey), publicKey: newPublicKey(alg, id, publicKey) };
}

export function generateKeyPair<A extends AsymmetricAlgorithm>(
  availability: Availability,
  kind: 'signature' | 'kem',
  alg: A,
  options: KeyOptions = {},
): KeyPair<A> {
  asymmetricSpec(alg, availability, kind);
  const pair = generatePair(ALGORITHMS[alg].node);
  return pairFrom(alg, options.kid, pair.privateKey, pair.publicKey);
}

/** A key whose real type differs from its label is refused: the label is what later checks trust. */
function assertKeyType(key: KeyObject, alg: AsymmetricAlgorithm): void {
  const actual = key.asymmetricKeyType ?? 'unknown';
  if (actual !== ALGORITHMS[alg].node) throw mismatch(alg, actual);
}

export function importPublicKey<A extends AsymmetricAlgorithm>(availability: Availability, record: PublicKeyRecord<A>): PublicKey<A> {
  asymmetricSpec(record?.alg, availability);
  const der = fromBase64Url(record.spki, 'public key');
  let key: KeyObject;
  try {
    key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch (error) {
    throw invalid('public key is not valid SubjectPublicKeyInfo', error);
  }
  assertKeyType(key, record.alg);
  const kid = record.kid ?? derivedKeyId(key);
  assertKeyId(kid);
  return newPublicKey(record.alg, kid, key);
}

export function importPrivateKey<A extends AsymmetricAlgorithm>(availability: Availability, record: PrivateKeyRecord<A>): PrivateKey<A> {
  asymmetricSpec(record?.alg, availability);
  const der = fromBase64Url(record.pkcs8, 'private key');
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  } catch {
    // The cause is dropped on purpose: a parser message could quote key material.
    throw invalid('private key is not valid PKCS #8');
  }
  assertKeyType(key, record.alg);
  return pairFrom(record.alg, record.kid, key, createPublicKey(key)).privateKey;
}

export function exportPublicKey<A extends AsymmetricAlgorithm>(key: PublicKey<A>): Required<PublicKeyRecord<A>> {
  const material = materialOf(key, 'public');
  if (!material) throw invalid('not a public key made by the crypto registry');
  return { alg: key.alg, kid: key.kid, spki: toBase64Url(material.export({ type: 'spki', format: 'der' })) };
}

/** The private key in storable form. This is secret material. */
export function exportPrivateKey<A extends AsymmetricAlgorithm>(key: PrivateKey<A>): Required<PrivateKeyRecord<A>> {
  const material = materialOf(key, 'private');
  if (!material) throw invalid('not a private key made by the crypto registry');
  return { alg: key.alg, kid: key.kid, pkcs8: toBase64Url(material.export({ type: 'pkcs8', format: 'der' })) };
}

export function publicKeyOf<A extends AsymmetricAlgorithm>(key: PrivateKey<A>): PublicKey<A> {
  const material = materialOf(key, 'private');
  if (!material) throw invalid('not a private key made by the crypto registry');
  return newPublicKey(key.alg, key.kid, createPublicKey(material));
}

/** The key with this id among one key or several; `undefined` when there is none. */
export function selectKey<K extends { readonly kid: string }>(keys: K | readonly K[], kid: string): K | undefined {
  const list: readonly K[] = Array.isArray(keys) ? (keys as readonly K[]) : [keys as K];
  return list.find((key) => key.kid === kid);
}
