/**
 * Changes to the secret of SIGNING_KEY_REF, each made of the present value and returned whole: a new
 * key that begins at a set time, a key that is taken out, and the public half for whoever checks a
 * ledger offline. Nothing here writes a file: `tools/make-signing-key.mjs` prints what these return.
 */
import { ErrorCodes, PlatformError, cryptoRegistry, type PrivateKeyRecord, type SignatureAlgorithm, type SigningKeyRecord } from '@ameen/kernel';
import { makeSigningKeys } from './secrets.js';
import { parseSigningKeySet } from './signing.js';

interface Times {
  readonly notBefore?: string;
  readonly notAfter?: string;
}
type Held = Required<PrivateKeyRecord<SignatureAlgorithm>> & Times;

/** The secret in its second form: keys that can sign, newest first, and the public keys of those taken out. */
export interface SigningKeyFile {
  readonly keys: readonly Held[];
  readonly earlier: readonly SigningKeyRecord[];
}

/** How long an earlier key stays valid after the next one began: for what was on its way, and for a node whose clock is behind. */
export const OVERLAP_MS = 3_600_000;
const KID = /^[A-Za-z0-9._-]{1,64}$/;

const refuse = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `signing key: ${detail}`);
const iso = (ms: number): string => new Date(ms).toISOString();

function read(text: string): SigningKeyFile {
  // Checked as the server checks it; what is worked on is the text itself, so that a key this runtime cannot use is carried along.
  parseSigningKeySet(text);
  const parsed = JSON.parse(text) as Held[] | { keys: Held[]; earlier?: SigningKeyRecord[] };
  return Array.isArray(parsed) ? { keys: parsed, earlier: [] } : { keys: parsed.keys, earlier: parsed.earlier ?? [] };
}

/** The public half of a key that can sign, with its times. Undefined where this runtime lacks the algorithm. */
function publicOf({ alg, kid, pkcs8, notBefore, notAfter }: Held): SigningKeyRecord | undefined {
  if (!cryptoRegistry.isAvailable(alg)) return undefined;
  const open = cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(cryptoRegistry.importPrivateKey({ alg, kid, pkcs8 })));
  return { ...open, ...(notBefore === undefined ? {} : { notBefore }), ...(notAfter === undefined ? {} : { notAfter }) };
}

export interface KeyChange {
  /** The name of the new key. No key of the file may have it. */
  readonly kid: string;
  /** When the new key begins to sign, in milliseconds. Every node must have the new file before. */
  readonly from: number;
  readonly now: number;
}

/**
 * The file with a new key in front that begins to sign at `from`. The keys before it end an hour
 * after that, unless they end earlier; one whose time is over already gives up its private half
 * and stays as a public key, so that what it signed goes on verifying.
 */
export function changeSigningKeys(text: string, { kid, from, now }: KeyChange): SigningKeyFile {
  const file = read(text);
  if (!KID.test(kid)) throw refuse('a key id takes letters, digits, dots, hyphens and underscores');
  if ([...file.keys, ...file.earlier].some((key) => key.kid === kid)) throw refuse(`there is a key ${kid} already; a new key needs a name of its own`);
  if (!Number.isFinite(from) || from < now) throw refuse('the new key cannot begin in the past: what was signed since would not verify');
  const latest = Math.max(...file.keys.map(({ notBefore }) => (notBefore === undefined ? Number.NEGATIVE_INFINITY : Date.parse(notBefore))));
  if (from <= latest) throw refuse(`a key of the file begins at ${iso(latest)}; the new one must begin after it`);
  const made = makeSigningKeys(kid).map((key): Held => ({ ...cryptoRegistry.exportPrivateKey(key), notBefore: iso(from) }));
  const end = from + OVERLAP_MS;
  const keys: Held[] = [...made];
  const earlier: SigningKeyRecord[] = [...file.earlier];
  for (const key of file.keys) {
    const until = key.notAfter === undefined ? end : Math.min(Date.parse(key.notAfter), end);
    const open = publicOf({ ...key, notAfter: iso(until) });
    if (until <= now && open) earlier.unshift(open);
    else keys.push({ ...key, notAfter: iso(until) });
  }
  return checked({ keys, earlier });
}

/**
 * The file without the private half of the key `kid`, which is valid only up to `at` from then on:
 * for a key that is no longer needed, and for one that somebody else may hold, with the time from
 * which it is not to be believed. What it signed with a later time no longer verifies.
 */
export function retireSigningKey(text: string, kid: string, at: number): SigningKeyFile {
  const file = read(text);
  if (!Number.isFinite(at)) throw refuse('the time cannot be read');
  const cut = <T extends Times>(key: T): T => ({ ...key, notAfter: iso(key.notAfter === undefined ? at : Math.min(Date.parse(key.notAfter), at)) });
  if (![...file.keys, ...file.earlier].some((key) => key.kid === kid)) throw refuse(`there is no key ${kid}`);
  const out = file.keys.filter((key) => key.kid === kid).map((key) => publicOf(cut(key)));
  if (out.some((open) => open === undefined)) throw refuse('this runtime lacks the algorithm of one of these keys and cannot make its public half; do this where the server runs');
  const earlier = [...(out as SigningKeyRecord[]), ...file.earlier.map((key) => (key.kid === kid ? cut(key) : key))];
  for (const key of earlier) {
    if (key.notBefore !== undefined && key.notAfter !== undefined && Date.parse(key.notBefore) >= Date.parse(key.notAfter)) throw refuse(`the key ${key.kid} begins at ${key.notBefore}; it cannot end before that. Leave it out of the file instead: nothing it signed is to be believed`);
  }
  return checked({ keys: file.keys.filter((key) => key.kid !== kid), earlier });
}

function checked(file: SigningKeyFile): SigningKeyFile {
  if (!file.keys.some(({ alg }) => alg === 'ed25519')) throw refuse('no Ed25519 key that can sign would be left; make the next key first');
  try {
    parseSigningKeySet(JSON.stringify(file));
  } catch {
    throw refuse('the file would hold more than 8 keys that can sign, or more than 32 earlier ones; take out one that is over');
  }
  return file;
}

/** What a verifier is given: every public key of the file with its time of validity, and nothing private. */
export function publicSigningKeys(text: string): readonly SigningKeyRecord[] {
  const file = read(text);
  return [...file.keys.flatMap((key) => publicOf(key) ?? []), ...file.earlier];
}
