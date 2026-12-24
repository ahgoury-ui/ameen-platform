/**
 * The public keys of token issuers. A key set is fetched through an injected fetcher, kept for a
 * while, and refreshed at a bounded rate: a token that names a key nobody has heard of cannot make
 * the platform call the issuer more often than once per `minRefreshMs`. When the issuer cannot be
 * reached, keys fetched before stay usable for `maxStaleMs`; after that, or with none, tokens of
 * that issuer are refused. Nothing here decides whether a key fits an algorithm; the verifier does.
 */
import { ErrorCodes, PlatformError, bindTenantContext, type Clock } from '@ameen/kernel';
import { checkKeysUri, type IssuerConfig } from './issuer-config.js';
import { isObject, parseStrictJson } from './strict-json.js';

/** Returns the body of the key set document as text. Rejects when it cannot. Must not follow redirects. */
export type KeySetFetcher = (uri: string) => Promise<string>;

export interface KeySourceOptions {
  /** Without one, an issuer configured with `jwksUri` has no keys and its tokens are refused. */
  readonly fetcher?: KeySetFetcher;
  readonly clock: Clock;
  /** How long a fetched set is used without asking again. Default 1 hour. */
  readonly freshMs?: number;
  /** The least time between two fetches of one address, whatever tokens arrive. Default 1 minute. */
  readonly minRefreshMs?: number;
  /** How long a set stays usable when the issuer cannot be reached. Default 24 hours. */
  readonly maxStaleMs?: number;
  /** Addresses remembered at once. Default 256. */
  readonly maxSets?: number;
  /** The longest one fetch may take, whatever the fetcher does. Default 10 seconds. */
  readonly fetchTimeoutMs?: number;
  /** Resolves after the given time. Defaults to a timer of the runtime that does not keep the process alive. */
  readonly wait?: (ms: number) => Promise<void>;
}

export interface KeySource {
  /** The published keys with this `kid`. Empty when the issuer has none; `unavailable` when its keys cannot be had. */
  keysFor(config: IssuerConfig, kid: string): Promise<readonly Record<string, unknown>[]>;
}

export const MAX_KEY_SET_CHARS = 65_536;
const MAX_KEYS = 64;
const KEY_SET_BOUNDS = { maxDepth: 6, maxValues: 4096 };

interface CachedSet {
  keys: Map<string, Record<string, unknown>[]>;
  /** When the keys in use were fetched; `undefined` before the first success. */
  fetchedAt: number | undefined;
  /** When the issuer was last asked, successfully or not. */
  attemptedAt: number;
  pending: Promise<void> | undefined;
}

/** The keys of a key set document, by `kid`. Keys without a `kid` cannot be named by a token and are left out. */
export function readKeySet(document: unknown): Map<string, Record<string, unknown>[]> {
  const keys = isObject(document) ? document['keys'] : undefined;
  if (!Array.isArray(keys) || keys.length > MAX_KEYS) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `a key set lists at most ${MAX_KEYS} keys`);
  const byId = new Map<string, Record<string, unknown>[]>();
  for (const key of keys) {
    if (!isObject(key) || typeof key['kid'] !== 'string' || key['kid'].length === 0 || key['kid'].length > 256) continue;
    byId.set(key['kid'], [...(byId.get(key['kid']) ?? []), key]);
  }
  return byId;
}

function unavailable(detail: string, cause?: unknown): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, detail, cause === undefined ? {} : { cause });
}

/** A fetcher that never answers must not hold the sign-ins that wait for it: the wait ends when the time is up. */
function boundedBy(wait: (ms: number) => Promise<void>, ms: number): (fetching: Promise<string>) => Promise<string> {
  return (fetching) => Promise.race([fetching, wait(ms).then((): never => {
    throw unavailable('the key set address did not answer in time');
  })]);
}

export function createKeySource(options: KeySourceOptions): KeySource {
  const { clock, fetcher } = options;
  const freshMs = options.freshMs ?? 3_600_000;
  const minRefreshMs = options.minRefreshMs ?? 60_000;
  const maxStaleMs = options.maxStaleMs ?? 86_400_000;
  const maxSets = options.maxSets ?? 256;
  const bounded = boundedBy(options.wait ?? ((ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref())), options.fetchTimeoutMs ?? 10_000);
  const sets = new Map<string, CachedSet>();
  const inline = new WeakMap<object, Map<string, Record<string, unknown>[]>>();
  // A fetch serves every tenant that uses the issuer, so it runs in no tenant's flow: bound here, at composition.
  const outside = bindTenantContext((uri: string): Promise<string> => (fetcher ? fetcher(uri) : Promise.reject(unavailable('no key set fetcher is configured'))));

  async function refresh(uri: string, set: CachedSet): Promise<void> {
    set.attemptedAt = clock.now();
    try {
      const text = await bounded(outside(uri));
      if (typeof text !== 'string' || text.length > MAX_KEY_SET_CHARS) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the key set document is too large');
      set.keys = readKeySet(parseStrictJson(text, KEY_SET_BOUNDS));
      set.fetchedAt = clock.now();
    } catch {
      // The keys in use, if any, stay in use; `usable` decides for how long.
    } finally {
      set.pending = undefined;
    }
  }

  function setFor(uri: string): CachedSet {
    let set = sets.get(uri);
    if (!set) {
      if (sets.size >= maxSets) sets.delete(sets.keys().next().value as string);
      sets.set(uri, (set = { keys: new Map(), fetchedAt: undefined, attemptedAt: Number.NEGATIVE_INFINITY, pending: undefined }));
    }
    return set;
  }

  async function fetched(uri: string, kid: string): Promise<readonly Record<string, unknown>[]> {
    const set = setFor(checkKeysUri(uri));
    const now = clock.now();
    const stale = set.fetchedAt === undefined || now - set.fetchedAt >= freshMs;
    const cached = set.keys.get(kid);
    // A key that is here and fresh is served at once. A refresh that someone else caused, by naming
    // a key nobody has heard of, is not waited for: a sender without a valid token cannot hold up those with one.
    if (!stale && cached) return cached;
    if (set.pending) await set.pending;
    else if (now - set.attemptedAt >= minRefreshMs) await (set.pending = refresh(uri, set));
    if (set.fetchedAt === undefined || clock.now() - set.fetchedAt >= Math.max(maxStaleMs, freshMs)) throw unavailable('the keys of this issuer cannot be fetched');
    return set.keys.get(kid) ?? [];
  }

  return {
    async keysFor(config, kid) {
      if (config.jwksUri !== undefined) return fetched(config.jwksUri, kid);
      const document = config.jwks ?? { keys: [] };
      let byId = inline.get(document);
      if (!byId) inline.set(document, (byId = readKeySet(document)));
      return byId.get(kid) ?? [];
    },
  };
}

export interface FetchKeySetOptions {
  /** Defaults to the runtime's `fetch`. */
  readonly fetch?: typeof fetch;
  /** Default 5000. */
  readonly timeoutMs?: number;
}

/**
 * A fetcher on `fetch`: `https` only, no redirects, no credentials, a time limit, and a body read
 * only up to the size limit. The host is not checked against private ranges here; the composition
 * root wraps the fetcher with the outbound guard where one is required.
 */
export function createFetchKeySetFetcher(options: FetchKeySetOptions = {}): KeySetFetcher {
  const call = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  return async (uri) => {
    const response = await call(checkKeysUri(uri), { method: 'GET', redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200 || !response.body) throw unavailable(`the key set address answered ${response.status}`);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > MAX_KEY_SET_CHARS) throw unavailable('the key set document is too large');
    }
    return text + decoder.decode();
  };
}
