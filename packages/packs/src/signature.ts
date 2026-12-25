/**
 * Signed packs. What is signed is a statement that names the pack, its version and the digest of
 * every file, so a file that is changed, added or taken away is found, and so is a signature taken
 * from another pack. Which keys are trusted is said by the operator and never read from a pack.
 */
import {
  ErrorCodes, PlatformError, canonicalJson, isPlainObject,
  type CompositeSignature, type CryptoRegistry, type PublicKeyRecord, type SignatureAlgorithm, type SigningKey, type VerifyKey,
} from './kernel.js';
import { DEVELOPMENT_KEYS } from './development-key.js';
import { SIGNATURE_FILE, type PackFiles } from './files.js';

const FORMAT = 1;
const PURPOSE = 'ameen.pack-signature';

export interface PackIdentity {
  readonly id: string;
  readonly version: string;
}

/** The content of `signature.json`. */
export interface PackSignature {
  readonly format: typeof FORMAT;
  readonly pack: string;
  readonly version: string;
  /** Digest of every file but this one, by path. For saying which file differs; what counts is computed anew. */
  readonly files: Readonly<Record<string, string>>;
  readonly signature: CompositeSignature;
}

export interface TrustPolicy {
  /** The public keys whose signature is accepted. Several while a key is being replaced. */
  readonly keys: readonly PublicKeyRecord[];
  /** Algorithms that must each be there and be valid. Default: `ed25519`. */
  readonly require?: readonly SignatureAlgorithm[];
  /** Algorithms a signature may carry at all. Default: `ed25519` and `ml-dsa-65`. */
  readonly allow?: readonly SignatureAlgorithm[];
  /** Whether the key everybody has may be among `keys`. Default `refuse`. */
  readonly developmentKeys?: 'accept' | 'refuse';
}

export interface Verified {
  /** Identifies exactly this content. */
  readonly digest: string;
  readonly keyIds: readonly string[];
  readonly algorithms: readonly SignatureAlgorithm[];
  /** For the record: a signature this runtime could not check, or a development key. */
  readonly notices: readonly string[];
}

const invalid = (detail: string): PlatformError => new PlatformError(ErrorCodes.SIGNATURE_INVALID, `pack signature: ${detail}`);

function digestsOf(crypto: CryptoRegistry, files: PackFiles): Record<string, string> {
  const entries = [...files].filter(([path]) => path !== SIGNATURE_FILE).sort(([left], [right]) => (left < right ? -1 : 1));
  return Object.fromEntries(entries.map(([path, text]) => [path, crypto.formatDigest(crypto.hash('sha-256', text))]));
}

const statement = ({ id, version }: PackIdentity, files: Readonly<Record<string, string>>): string => canonicalJson({ purpose: PURPOSE, format: FORMAT, pack: id, version, files });

/** What names one content of a pack: the digest of the statement that is signed. */
export const digestOfFiles = (crypto: CryptoRegistry, identity: PackIdentity, files: PackFiles): string => crypto.formatDigest(crypto.hash('sha-256', statement(identity, digestsOf(crypto, files))));

export function signPack(crypto: CryptoRegistry, identity: PackIdentity, files: PackFiles, keys: readonly SigningKey[]): PackSignature {
  const digests = digestsOf(crypto, files);
  return { format: FORMAT, pack: identity.id, version: identity.version, files: digests, signature: crypto.signComposite(keys, statement(identity, digests)) };
}

function readSignature(files: PackFiles): PackSignature {
  const text = files.get(SIGNATURE_FILE);
  if (text === undefined) throw invalid(`there is no ${SIGNATURE_FILE}`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid(`${SIGNATURE_FILE} is not JSON`);
  }
  const fits = isPlainObject(value) && Object.keys(value).sort().join() === 'files,format,pack,signature,version' && value['format'] === FORMAT && typeof value['pack'] === 'string' && typeof value['version'] === 'string' && isPlainObject(value['files']) && isPlainObject(value['signature']);
  if (!fits) throw invalid(`${SIGNATURE_FILE} is not in the format ${FORMAT}`);
  return value as unknown as PackSignature;
}

function differences(listed: Readonly<Record<string, unknown>>, found: Readonly<Record<string, string>>): string[] {
  const names = [...new Set([...Object.keys(listed), ...Object.keys(found)])].sort();
  return names.flatMap((name) => {
    if (!Object.hasOwn(found, name)) return [`${name} is missing`];
    if (!Object.hasOwn(listed, name)) return [`${name} was added`];
    return listed[name] === found[name] ? [] : [`${name} was changed`];
  });
}

const isDevelopmentKey = (key: Pick<PublicKeyRecord, 'spki'>): boolean => DEVELOPMENT_KEYS.some((known) => known.spki === key.spki);

/** The trusted keys, ready for use. Made once; refuses a policy that would trust nobody or everybody. */
export interface Trust {
  readonly keys: readonly VerifyKey[];
  readonly policy: Required<TrustPolicy>;
  readonly notices: readonly string[];
}

export function trustOf(crypto: CryptoRegistry, given: TrustPolicy): Trust {
  const policy: Required<TrustPolicy> = { require: ['ed25519'], allow: ['ed25519', 'ml-dsa-65'], developmentKeys: 'refuse', ...given };
  if (policy.keys.length === 0) throw invalid('no key is trusted, so no pack can be loaded');
  const keys: VerifyKey[] = [];
  const notices: string[] = [];
  for (const record of policy.keys) {
    if (!policy.allow.includes(record.alg as SignatureAlgorithm)) throw new PlatformError(ErrorCodes.ALGORITHM_NOT_ALLOWED, 'pack signature: a trusted key is of an algorithm that is not allowed');
    if (!crypto.isAvailable(record.alg)) {
      notices.push(`this runtime has no ${record.alg}: signatures made with it are not checked`);
      continue;
    }
    const key = crypto.importPublicKey(record as PublicKeyRecord<SignatureAlgorithm>);
    // Compared as exported, so that another writing of the same key is found as well.
    if (isDevelopmentKey(crypto.exportPublicKey(key))) {
      if (policy.developmentKeys !== 'accept') throw invalid('a development key is among the trusted keys, and is not accepted here');
      notices.push(`the development key ${key.kid} is trusted: anyone can sign with it`);
    }
    keys.push(key);
  }
  return { keys, policy, notices };
}

/** Checks the signature over the files as they are. `signature_invalid` for anything that does not hold. */
export function verifyPack(crypto: CryptoRegistry, trust: Trust, files: PackFiles): Verified & { readonly identity: PackIdentity } {
  const signed = readSignature(files);
  const digests = digestsOf(crypto, files);
  const changed = differences(signed.files, digests);
  if (changed.length > 0) throw invalid(`the files are not the ones that were signed: ${changed.slice(0, 10).join(', ')}`);
  const identity = { id: signed.pack, version: signed.version };
  const text = statement(identity, digests);
  let result: ReturnType<CryptoRegistry['verifyComposite']>;
  try {
    result = crypto.verifyComposite(signed.signature, text, trust.keys, { require: trust.policy.require, allow: trust.policy.allow });
  } catch (error) {
    if (error instanceof PlatformError && (error.code === ErrorCodes.ALGORITHM_NOT_ALLOWED || error.code === ErrorCodes.ALGORITHM_UNSUPPORTED)) throw error;
    throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, 'pack signature: it was not made by a trusted key over these files', { cause: error });
  }
  const notices = [...trust.notices, ...result.unverified.map((alg) => `the ${alg} signature of ${identity.id} was not checked: this runtime has no ${alg}`)];
  return { identity, digest: crypto.formatDigest(crypto.hash('sha-256', text)), keyIds: signed.signature.signatures.map((part) => part.kid), algorithms: result.verified, notices };
}

/** For tools: whether a signature holds, without reading what was signed. */
export const checkSignature = (crypto: CryptoRegistry, policy: TrustPolicy, files: PackFiles): Verified => verifyPack(crypto, trustOf(crypto, policy), files);

/** Trusted keys as an operator writes them: a JSON array of `{ alg, kid, spki }`, or `{ "keys": [...] }`. */
export function parseTrustedKeys(text: string): readonly PublicKeyRecord[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the file of trusted pack keys is not JSON');
  }
  const keys: unknown = isPlainObject(value) ? value['keys'] : value;
  const fits = Array.isArray(keys) && keys.length > 0 && keys.length <= 32 && keys.every((key: unknown) => isPlainObject(key) && Object.keys(key).every((name) => ['alg', 'kid', 'spki'].includes(name)) && ['alg', 'kid', 'spki'].every((name) => typeof key[name] === 'string'));
  if (!fits) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the file of trusted pack keys holds a list of { alg, kid, spki } and nothing else');
  return keys as readonly PublicKeyRecord[];
}
