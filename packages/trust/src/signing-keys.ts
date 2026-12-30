/**
 * What a signer knows of its signing service: the list of keys, kept for a while, asked for again
 * when a signature names a key that is not on it, and the service itself, which is waited for only
 * so long and left alone for a while after it did not answer. Every failure of the service is that
 * it is away: its own refusals say nothing about a ledger. See decision 0118.
 */
import {
  ErrorCodes,
  PlatformError,
  SIGNATURE_ALGORITHMS,
  type Clock,
  type CryptoRegistry,
  type SigningKeyRecord,
  type SigningKeys,
  type SigningServicePort,
  type VerifyKey,
} from '@ameen/kernel';
import { spanOf } from './key-validity.js';

export interface Loaded {
  readonly keys: SigningKeys;
  readonly published: readonly SigningKeyRecord[];
  readonly verify: readonly VerifyKey[];
  readonly at: number;
}

/** A key as a signature names it. */
export interface KeyName {
  readonly alg: string;
  readonly kid: string;
}

export interface ServiceSettings {
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  readonly timeoutMs: number;
  readonly keepMs: number;
}

/** How often the service is asked again for key ids that are not on the list, within the time a list is kept: one question in each such part of it. */
const QUESTIONS = 8;
/** The most such ids that are remembered as asked for; beyond them an id is asked for again, at the same pace. */
const MAX_MISSED = 64;
/** The longest time a service that did not answer is left alone. */
const MAX_PAUSE_MS = 60_000;

export function away(what: string, cause?: unknown): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, `signer: the signing service ${what}; nothing is signed and nothing is checked until it does`, cause === undefined ? {} : { cause });
}

const nameOf = ({ alg, kid }: KeyName): string => JSON.stringify([alg, kid]);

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

export class SigningKeysOfService {
  readonly #service: SigningServicePort;
  readonly #settings: ServiceSettings;
  #loaded: Loaded | undefined;
  #loading: Promise<Loaded> | undefined;
  /** Key ids that were not on the list, since when, and the one reading they share. */
  #missed: { readonly since: number; readonly ids: Set<string>; asked?: number; again?: Promise<Loaded>; failed?: boolean } | undefined;
  /** Set while a service that did not answer is left alone. */
  #quiet: { readonly since: number; readonly until: number; readonly ms: number } | undefined;

  constructor(service: SigningServicePort, settings: ServiceSettings) {
    this.#service = service;
    this.#settings = settings;
  }

  /**
   * One call of the service. It is waited for only so long; after it did not answer it is not
   * asked for a while, twice as long each time up to a minute, so that not every caller waits the
   * whole time for a service that hangs. Whatever it fails with, it counts as away.
   */
  ask<T>(what: string, call: (service: SigningServicePort) => Promise<T>): Promise<T> {
    const { clock, timeoutMs } = this.#settings;
    const [now, quiet] = [clock.now(), this.#quiet];
    if (quiet && now >= quiet.since && now < quiet.until) {
      return Promise.reject(away(`did not answer at ${new Date(quiet.since).toISOString()} and is not asked again before ${new Date(quiet.until).toISOString()}`));
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const [since, ms] = [clock.now(), Math.min(MAX_PAUSE_MS, quiet ? quiet.ms * 2 : timeoutMs)];
        this.#quiet = { since, until: since + ms, ms };
        reject(away(`did not answer within ${timeoutMs} ms when asked ${what}`));
      }, timeoutMs);
      Promise.resolve()
        .then(() => call(this.#service))
        .then((answer) => {
          this.#quiet = undefined;
          resolve(answer);
        }, (error: unknown) => reject(away(`failed when asked ${what}`, error)))
        .finally(() => clearTimeout(timer));
    });
  }

  /** Asks the service for its list. Everybody who waits for the same answer is told the same; the list this node holds stays until a new one is there. */
  #fetch(): Promise<Loaded> {
    const { clock, crypto } = this.#settings;
    this.#loading ??= this.ask('for its keys', (service) => service.keys())
      .then((keys) => {
        try {
          return (this.#loaded = readKeys(keys, crypto, clock.now()));
        } catch (error) {
          throw away('gave a list of keys that cannot be used', error);
        }
      })
      .finally(() => (this.#loading = undefined));
    return this.#loading;
  }

  /** The list of keys, asked for when the one this node holds is older than a list is kept. After a failure the next call asks again. */
  load(): Promise<Loaded> {
    const { clock, keepMs } = this.#settings;
    const loaded = this.#loaded;
    if (loaded && clock.now() - loaded.at < keepMs && clock.now() >= loaded.at) return Promise.resolve(loaded);
    return this.#fetch();
  }

  /**
   * The list for checking something that names these keys. Where one of them is not on the list
   * this node has, the service is asked again, since it may have begun to use a key: once for each
   * such id, and at most once in an eighth of the time a list is kept, however many ids somebody
   * makes up, so that a key that is new is known after that time at the latest. The list this node
   * has stays in force while the service does not answer, for signing and for all that names keys
   * on it: a made-up id stops nothing of that. What names a key that is not on it cannot be judged
   * then, since the key may be new: the answer is that the service is away, never that the key is
   * unknown, and the id is asked for again.
   */
  async naming(named: readonly KeyName[]): Promise<Loaded> {
    const current = await this.load();
    const unknown = named.filter((one) => typeof one?.alg === 'string' && typeof one.kid === 'string' && !current.published.some((key) => key.alg === one.alg && key.kid === one.kid)).map(nameOf);
    if (unknown.length === 0) return current;
    const [now, { keepMs }] = [this.#settings.clock.now(), this.#settings];
    let missed = this.#missed;
    if (!missed || now - missed.since >= keepMs || now < missed.since) this.#missed = missed = { since: now, ids: new Set() };
    if (missed.again) return missed.again;
    if (unknown.every((id) => missed.ids.has(id))) return current;
    if (missed.asked !== undefined && now >= missed.asked && now - missed.asked < keepMs / QUESTIONS) {
      if (!missed.failed) return current;
      throw away(`did not answer when it was asked for a key that is not on the list this node has, and is not asked for it again before ${new Date(missed.asked + keepMs / QUESTIONS).toISOString()}`);
    }
    const added = unknown.filter((id) => !missed.ids.has(id) && missed.ids.size < MAX_MISSED && missed.ids.add(id));
    missed.asked = now;
    const again = this.#fetch();
    missed.again = again;
    try {
      const loaded = await again;
      missed.failed = false;
      return loaded;
    } catch (error) {
      // Nobody learned whether these keys exist: they are asked for again, and until then nothing is said of them.
      missed.failed = true;
      for (const id of added) missed.ids.delete(id);
      throw error;
    } finally {
      delete missed.again;
    }
  }
}
