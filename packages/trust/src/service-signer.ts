/**
 * A signer whose keys are in a signing service, behind the kernel's `SigningServicePort`: the
 * service in this process for the defaults, or one outside. The service is not believed: its
 * answer is checked under the public keys before anything is stored with it, it is waited for only
 * so long, and whatever goes wrong signs nothing. See decision 0118.
 */
import {
  COMPOSITE_SIGNATURE,
  ErrorCodes,
  PlatformError,
  SIGNATURE_ALGORITHMS,
  cryptoRegistry,
  isPlatformError,
  systemClock,
  type Clock,
  type CompositeSignature,
  type CryptoRegistry,
  type SignatureAlgorithm,
  type SigningKeyRecord,
  type SigningKeys,
  type SigningServicePort,
  type VerifyKey,
} from '@ameen/kernel';
import type { LedgerSignature } from './format.js';
import { momentOf, spanOf, validAt } from './key-validity.js';
import type { LedgerSigner } from './signer.js';

export interface ServiceSignerOptions {
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** How long the service is waited for, for its keys and for a signature. Default 10 seconds, as for the key service. */
  readonly timeoutMs?: number;
  /** How long the list of keys is used before the service is asked again. Default 30 seconds. */
  readonly keepMs?: number;
  /** Told once for each thing that makes signatures weaker than they could be, such as a runtime without ML-DSA-65. */
  readonly onNotice?: (code: SignerNotice, detail: string) => void;
}

export type SignerNotice = 'classical_only.runtime' | 'classical_only.no_key';

interface Loaded {
  readonly keys: SigningKeys;
  readonly published: readonly SigningKeyRecord[];
  readonly verify: readonly VerifyKey[];
  readonly at: number;
}

const POST_QUANTUM = 'ml-dsa-65';

function away(what: string, cause?: unknown): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, `signer: the signing service ${what}; nothing is signed and nothing is checked until it does`, cause === undefined ? {} : { cause });
}

/** The answer, unless it takes longer than the service is waited for. */
function inTime<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(away(`did not answer within ${ms} ms when asked ${what}`)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** A failure of the service as callers are to see it: its own refusal where it gave one, and otherwise that it is away. */
function failed(error: unknown, what: string): PlatformError {
  return isPlatformError(error) ? error : away(`failed when asked ${what}`, error);
}

/** Reads the list of keys a service gave. One that cannot be used is no list: a key left out silently would be a key nobody checks. */
function readKeys(keys: SigningKeys, crypto: CryptoRegistry, at: number): Loaded {
  const { signing, earlier } = keys ?? {};
  if (!Array.isArray(signing) || !Array.isArray(earlier)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'no list of keys');
  const published = [...(signing as readonly SigningKeyRecord[]), ...(earlier as readonly SigningKeyRecord[])];
  const names = published.map((record) => JSON.stringify([record?.alg, record?.kid]));
  if (new Set(names).size !== names.length) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'two keys of one algorithm have the same id');
  const verify = published.flatMap((record) => {
    if (!(SIGNATURE_ALGORITHMS as readonly string[]).includes(record?.alg) || typeof record.kid !== 'string') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'not a key of a signing algorithm');
    spanOf(record);
    return crypto.isAvailable(record.alg) ? [crypto.importPublicKey(record)] : [];
  });
  return { keys, published: Object.freeze(published), verify, at };
}

/** The key of an algorithm that signs at a moment: of those valid then, the one whose validity began last; of several with the same beginning, the first listed. */
function signingAt(signing: readonly SigningKeyRecord[], alg: SignatureAlgorithm, moment: number): SigningKeyRecord | undefined {
  let chosen: SigningKeyRecord | undefined;
  for (const record of signing) {
    if (record.alg !== alg || !validAt(record, moment)) continue;
    if (!chosen || (spanOf(record)?.from ?? Number.NEGATIVE_INFINITY) > (spanOf(chosen)?.from ?? Number.NEGATIVE_INFINITY)) chosen = record;
  }
  return chosen;
}

/** Throws unless the service answered with a valid signature of exactly the keys it was asked for. */
function checkAnswer(crypto: CryptoRegistry, answer: LedgerSignature, asked: readonly SigningKeyRecord[], message: string, verify: readonly VerifyKey[]): void {
  const parts = (answer as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE ? (answer as CompositeSignature).signatures : [answer as { alg?: unknown; kid?: unknown }];
  const same = Array.isArray(parts) && parts.length === asked.length && asked.every(({ alg, kid }) => parts.some((part) => part?.alg === alg && part.kid === kid));
  if (!same || (asked.length > 1) !== ((answer as { alg?: unknown }).alg === COMPOSITE_SIGNATURE)) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, 'not signed with the keys that were asked for');
  const allow = SIGNATURE_ALGORITHMS;
  if (asked.length > 1) crypto.verifyComposite(answer as CompositeSignature, message, verify, { require: asked.map(({ alg }) => alg), allow });
  else crypto.verify(answer as Exclude<LedgerSignature, CompositeSignature>, message, verify, { allow });
}

export function createServiceSigner(service: SigningServicePort, options: ServiceSignerOptions = {}): LedgerSigner {
  const { clock = systemClock, crypto = cryptoRegistry, timeoutMs = 10_000, keepMs = 30_000, onNotice } = options;
  let loaded: Loaded | undefined;
  let loading: Promise<Loaded> | undefined;
  const noticed = new Set<string>();
  const notice = (code: SignerNotice, detail: string): void => {
    if (noticed.has(code)) return;
    noticed.add(code);
    onNotice?.(code, detail);
  };
  /** Everybody who waits for the same list is told the same; after a failure the next call asks again. */
  const load = (): Promise<Loaded> => {
    if (loaded && clock.now() - loaded.at < keepMs && clock.now() >= loaded.at) return Promise.resolve(loaded);
    loading ??= inTime(Promise.resolve().then(() => service.keys()), timeoutMs, 'for its keys')
      .then((keys) => {
        try {
          return (loaded = readKeys(keys, crypto, clock.now()));
        } catch (error) {
          throw away('gave a list of keys that cannot be used', error);
        }
      }, (error: unknown) => {
        throw failed(error, 'for its keys');
      })
      .finally(() => (loading = undefined));
    return loading;
  };
  /** The keys that sign at a moment: Ed25519 always, and ML-DSA-65 with it where there is such a key and this runtime can check it. */
  const choose = ({ keys: { signing } }: Loaded, moment: number, at: string): SigningKeyRecord[] => {
    const classical = signingAt(signing, 'ed25519', moment);
    if (!classical) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `signer: no Ed25519 signing key is valid at ${at}; nothing is signed`);
    if (!crypto.isAvailable(POST_QUANTUM)) {
      notice('classical_only.runtime', 'this runtime has no ML-DSA-65: signatures are made with Ed25519 alone, and an ML-DSA-65 part of a signature is not checked here');
      return [classical];
    }
    const second = signingAt(signing, POST_QUANTUM, moment);
    if (!second) notice('classical_only.no_key', 'no ML-DSA-65 signing key is valid now: signatures are made with Ed25519 alone');
    return second ? [classical, second] : [classical];
  };
  return Object.freeze({
    async sign(message: string, at?: string): Promise<LedgerSignature> {
      const now = clock.now();
      const moment = at === undefined ? now : momentOf(at);
      const current = await load();
      const asked = choose(current, moment ?? now, moment === undefined ? new Date(now).toISOString() : (at ?? new Date(now).toISOString()));
      // A key with a time of validity is held against the time of what it signs: where that cannot be read, such a key would sign what no verifier accepts.
      if (moment === undefined && asked.some((record) => spanOf(record))) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'signer: the time of what is to be signed cannot be read, and the signing key is valid for a time only');
      const answer = await inTime(Promise.resolve().then(() => service.sign(asked.map(({ alg, kid }) => ({ alg, kid })), message)), timeoutMs, 'to sign').catch((error: unknown) => {
        throw failed(error, 'to sign');
      });
      try {
        checkAnswer(crypto, answer, asked, message, current.verify);
      } catch (error) {
        throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `signer: the signing service answered with something that is no valid signature of the key ${asked.map(({ kid }) => kid).join(', ')}; nothing is signed with it`, { cause: error });
      }
      return answer;
    },
    publicKeys: async () => (await load()).published,
  });
}
