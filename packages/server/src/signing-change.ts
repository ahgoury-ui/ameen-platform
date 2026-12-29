/**
 * Changes to the secret of SIGNING_KEY_REF, each made of the present value and returned whole: a new
 * key that begins at a set time, a key that is taken out, and the public half for whoever checks a
 * ledger offline. Nothing here writes a file: `tools/make-signing-key.mjs` prints what these return.
 */
import { ErrorCodes, PlatformError, cryptoRegistry, type PrivateKeyRecord, type SignatureAlgorithm, type SigningKeyRecord } from '@ameen/kernel';
import { makeSigningKeys } from './secrets.js';
import { validAt } from '@ameen/trust';
import { parseSigningKeySet, signingGap } from './signing.js';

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
  /**
   * When the new key begins to sign, in milliseconds. Every node must have the new file before.
   * Left out: in one hour; or at once, where no key of the file can sign any more, because every
   * moment until it begins nothing would be signed.
   */
  readonly from?: number;
  readonly now: number;
}

/**
 * The file with a new key in front that begins to sign at `from`. The keys before it end an hour
 * after that, unless they end earlier; one whose time is over already gives up its private half
 * and stays as a public key, so that what it signed goes on verifying.
 */
export function changeSigningKeys(text: string, { kid, from: given, now }: KeyChange): SigningKeyFile {
  const file = read(text);
  const none = !file.keys.some((key) => key.alg === 'ed25519' && validAt(key, now));
  const from = given ?? (none ? now : now + OVERLAP_MS);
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
  return checked({ keys, earlier }, now, none ? `No key of the file can sign now: leave --from out, and the new key begins at once (${iso(now)}); put the value on every server at once.` : 'Let the new key begin before the last of them ends.');
}

/**
 * The file in which the key `kid` is valid only up to `at`: for a key that is no longer needed,
 * and for one that somebody else may hold, with the time from which it is not to be believed. What
 * it signed after that time no longer verifies. From `at` on it has no private half here; while
 * `at` lies ahead it keeps it and goes on signing until then. Refused where no key could sign for
 * a time afterwards: the next key has to be in force first.
 */
export function retireSigningKey(text: string, kid: string, at: number, now: number): SigningKeyFile {
  const file = read(text);
  if (!Number.isFinite(at)) throw refuse('the time cannot be read');
  const cut = <T extends Times>(key: T): T => ({ ...key, notAfter: iso(key.notAfter === undefined ? at : Math.min(Date.parse(key.notAfter), at)) });
  if (![...file.keys, ...file.earlier].some((key) => key.kid === kid)) throw refuse(`there is no key ${kid}`);
  const named = file.keys.filter((key) => key.kid === kid).map(cut);
  const over = at <= now ? named.map((key) => publicOf(key)) : [];
  if (over.some((open) => open === undefined)) throw refuse('this runtime lacks the algorithm of one of these keys and cannot make its public half; do this where the server runs');
  const earlier = [...(over as SigningKeyRecord[]), ...file.earlier.map((key) => (key.kid === kid ? cut(key) : key))];
  for (const key of [...earlier, ...named]) {
    if (key.notBefore !== undefined && key.notAfter !== undefined && Date.parse(key.notBefore) >= Date.parse(key.notAfter)) throw refuse(`the key ${key.kid} begins at ${key.notBefore}; it cannot end before that. Leave it out of the file instead: nothing it signed is to be believed`);
  }
  const keys = at <= now ? file.keys.filter((key) => key.kid !== kid) : file.keys.map((key) => (key.kid === kid ? cut(key) : key));
  return checked({ keys, earlier }, now, 'Make the next key first (--after), with a beginning (--from) that every server has the new value by, and take this one out once the next has begun.');
}

/**
 * The file without one of its earlier public keys: for a key of which nothing that is still kept
 * was signed, when the value has grown too long for the secret store. What it signed no longer
 * verifies with this file. A key that can sign is not forgotten: take it out first.
 */
export function forgetSigningKey(text: string, kid: string, now: number): SigningKeyFile {
  const file = read(text);
  if (file.keys.some((key) => key.kid === kid)) throw refuse(`the key ${kid} can still sign; take it out first (--retire), and forget it when nothing it signed is kept any more`);
  if (!file.earlier.some((key) => key.kid === kid)) throw refuse(`there is no earlier key ${kid}`);
  return checked({ keys: file.keys, earlier: file.earlier.filter((key) => key.kid !== kid) }, now, '');
}

/** Refuses a file no server would start with, or with which the servers would sign nothing for a time. */
function checked(file: SigningKeyFile, now: number, hint: string): SigningKeyFile {
  if (!file.keys.some(({ alg }) => alg === 'ed25519')) throw refuse('no Ed25519 key that can sign would be left; make the next key first');
  const gap = signingGap(file.keys, now);
  if (gap) {
    const until = Number.isFinite(gap.until) ? `until ${iso(gap.until)}, when the next key begins` : 'and no key begins after that';
    throw refuse(`no Ed25519 key of the file could sign from ${iso(gap.from)} ${until}: a server would not start then, or would sign nothing. ${hint}`.trim());
  }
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
