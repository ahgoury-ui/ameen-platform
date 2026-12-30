/**
 * The keys the platform signs with, as the secret of SIGNING_KEY_REF holds them, and the signer made
 * of them: the server, and the program that looks at a restored copy, read them in the same way.
 * See docs/guides/signing.md and decision 0118.
 */
import {
  ErrorCodes, PlatformError, createLocalSigningService, cryptoRegistry, systemClock,
  type Clock, type CryptoRegistry, type HeldSigningKey, type PrivateKeyRecord, type SignatureAlgorithm, type SigningKey, type SigningKeyRecord, type SigningServicePort,
} from '@ameen/kernel';
import { createServiceSigner, validAt, type KeyValidity, type LedgerSigner, type SignerNotice } from '@ameen/trust';

/** What the secret holds, read: the keys that can sign, newest first, and the public keys of those that no longer do. */
export interface SigningKeySet {
  readonly held: readonly HeldSigningKey[];
  readonly earlier: readonly SigningKeyRecord[];
  /** Private keys that were left out because this runtime lacks their algorithm. */
  readonly skipped: readonly string[];
}

const MAX_HELD = 8;
const MAX_EARLIER = 32;
const ALGORITHMS: readonly string[] = ['ed25519', 'ml-dsa-65'];

const unreadable = (): PlatformError =>
  new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'the signing key cannot be read: it must be what tools/make-signing-key.mjs writes, a JSON list of private key records or { "keys": [...], "earlier": [...] }');

function timesOf(record: Record<string, unknown>): KeyValidity {
  const { notBefore, notAfter } = record;
  if ((notBefore !== undefined && typeof notBefore !== 'string') || (notAfter !== undefined && typeof notAfter !== 'string')) throw new Error('not a time');
  const times = { ...(notBefore === undefined ? {} : { notBefore }), ...(notAfter === undefined ? {} : { notAfter }) };
  // Throws when a time cannot be read: such a key would otherwise count as one without an end.
  validAt(times, 0);
  return times;
}

/**
 * The signing keys as `tools/make-signing-key.mjs` writes them. Two forms are read: the list of
 * private key records that every deployment has had so far, whose keys have no time of validity,
 * and an object with `keys`, each with its time, and `earlier`, the public keys of keys that were
 * taken out. A private key of an algorithm this runtime lacks is left out and named in `skipped`.
 */
export function parseSigningKeySet(text: string, crypto: CryptoRegistry = cryptoRegistry): SigningKeySet {
  try {
    const parsed = JSON.parse(text) as unknown;
    const { keys, earlier = [] } = (Array.isArray(parsed) ? { keys: parsed } : parsed) as { keys?: unknown; earlier?: unknown };
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_HELD || !Array.isArray(earlier) || earlier.length > MAX_EARLIER) throw new Error('not a list');
    const skipped: string[] = [];
    const held = (keys as Record<string, unknown>[]).flatMap((record): HeldSigningKey[] => {
      if (!ALGORITHMS.includes(String(record?.['alg'])) || typeof record['kid'] !== 'string') throw new Error('not a signing key');
      const times = timesOf(record);
      if (!crypto.isAvailable(record['alg'] as SignatureAlgorithm)) {
        skipped.push(`${String(record['kid'])} (${String(record['alg'])})`);
        return [];
      }
      const { alg, kid, pkcs8 } = record as unknown as Required<PrivateKeyRecord<SignatureAlgorithm>>;
      return [{ key: crypto.importPrivateKey({ alg, kid, pkcs8 }) as SigningKey, ...times }];
    });
    const public_ = (earlier as Record<string, unknown>[]).map((record): SigningKeyRecord => {
      if (!ALGORITHMS.includes(String(record?.['alg'])) || typeof record['kid'] !== 'string' || typeof record['spki'] !== 'string') throw new Error('not a public key');
      const { alg, kid, spki } = record as unknown as SigningKeyRecord;
      if (crypto.isAvailable(alg)) crypto.importPublicKey({ alg, kid, spki });
      return { alg, kid, spki, ...timesOf(record) };
    });
    if (!held.some(({ key }) => key.alg === 'ed25519')) throw new Error('no Ed25519 key');
    // Refuses two keys of one algorithm under one id, among those that sign and those that did.
    createLocalSigningService(held, { earlier: public_, crypto });
    return { held, earlier: public_, skipped };
  } catch {
    // Neither the value nor what was wrong with it is repeated: it holds private keys.
    throw unreadable();
  }
}

/**
 * The first stretch of time from `now` on in which no Ed25519 key of these can sign, although one
 * signs later or the keys end: `from` is where signing stops, `until` where a key begins again
 * (infinite where none does). Undefined when a key is valid now and the keys follow each other
 * without a hole. A last key that ends is no hole here: `from` is then undefined too, see `tellTimes`.
 */
export function signingGap(held: readonly (KeyValidity & { readonly alg: string })[], now: number): { readonly from: number; readonly until: number } | undefined {
  const spans = held.filter(({ alg }) => alg === 'ed25519').map(({ notBefore, notAfter }) => ({ from: notBefore === undefined ? Number.NEGATIVE_INFINITY : Date.parse(notBefore), until: notAfter === undefined ? Number.POSITIVE_INFINITY : Date.parse(notAfter) }));
  let covered = now;
  for (;;) {
    // As far as the keys that are valid at the moment reached so far carry on.
    const further = Math.max(covered, ...spans.filter(({ from, until }) => from <= covered && covered < until).map(({ until }) => until));
    if (further === covered) break;
    covered = further;
  }
  if (covered === Number.POSITIVE_INFINITY) return undefined;
  const next = Math.min(Number.POSITIVE_INFINITY, ...spans.filter(({ from }) => from > covered).map(({ from }) => from));
  return covered === now || Number.isFinite(next) ? { from: covered, until: next } : undefined;
}

export interface SignerLog {
  (level: 'info' | 'warn', event: string, fields: Readonly<Record<string, string>>): void;
}

const NOTICES: Readonly<Record<SignerNotice, string>> = {
  'classical_only.runtime': 'this runtime has no ML-DSA-65: checkpoints and receipts are signed with Ed25519 alone',
  'classical_only.no_key': 'no ML-DSA-65 signing key is valid now: checkpoints and receipts are signed with Ed25519 alone',
};

/** Says at a start what an operator has to know about the times of the keys: none valid now is an error, a change or an end ahead is told. */
function tellTimes({ held }: SigningKeySet, clock: Clock, log: SignerLog): void {
  const now = clock.now();
  const classical = held.filter(({ key }) => key.alg === 'ed25519');
  if (!classical.some((one) => validAt(one, now))) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `no Ed25519 signing key is valid at ${new Date(now).toISOString()}: nothing could be signed. Make a new key with tools/make-signing-key.mjs --after <the present file>`);
  for (const { key, notBefore } of held) {
    if (notBefore !== undefined && Date.parse(notBefore) > now) log('info', 'trust.signing_key.change_ahead', { kid: key.kid, alg: key.alg, notBefore });
  }
  const gap = signingGap(held.map(({ key, ...times }) => ({ alg: key.alg, ...times })), now);
  if (gap) log('warn', 'trust.signing_key.gap', { from: new Date(gap.from).toISOString(), until: new Date(gap.until).toISOString(), hint: 'no key of the file signs between these times: nothing is signed then, and the ledgers stop at their limit' });
  const ends = classical.map(({ notAfter }) => (notAfter === undefined ? Number.POSITIVE_INFINITY : Date.parse(notAfter)));
  const last = Math.max(...ends);
  if (Number.isFinite(last)) log('warn', 'trust.signing_key.ends', { notAfter: new Date(last).toISOString(), hint: 'after this time nothing is signed, and the ledgers stop at their limit; make a new key before it' });
}

export interface SignerInput {
  readonly clock?: Clock;
  readonly log?: SignerLog;
  readonly crypto?: CryptoRegistry;
  /** In place of the keys in this process: a signing service outside. Nothing in the platform makes one. */
  readonly service?: SigningServicePort;
}

/** The signer of a deployment whose keys are in its secret store: the signing service in this process, behind the same port as one outside. */
export function signerFromSecret(text: string, input: SignerInput = {}): LedgerSigner {
  const { clock = systemClock, log = () => undefined, crypto = cryptoRegistry } = input;
  const set = parseSigningKeySet(text, crypto);
  for (const skipped of set.skipped) log('warn', 'trust.signing_key.skipped', { key: skipped, hint: 'this runtime lacks its algorithm' });
  tellTimes(set, clock, log);
  return signerOver(createLocalSigningService(set.held, { earlier: set.earlier, crypto }), { clock, log, crypto });
}

export function signerOver(service: SigningServicePort, { clock = systemClock, log = () => undefined, crypto = cryptoRegistry }: SignerInput = {}): LedgerSigner {
  return createServiceSigner(service, { clock, crypto, onNotice: (code, detail) => log('warn', 'trust.signing_key.classical_only', { reason: code, hint: NOTICES[code] ?? detail }) });
}
