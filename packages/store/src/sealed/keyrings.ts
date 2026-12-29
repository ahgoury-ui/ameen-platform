/** The wrapped data keys of each tenant, kept in the tenant's own data, and the unwrapped ones this node holds for a moment. */
import { ErrorCodes, PlatformError, createLocalKeyService, cryptoRegistry, isPlatformError, isoTimestamp, platformScope, systemClock, tenantScope, type AeadKey, type Clock, type CryptoRegistry, type KeyServicePort, type TenantId, type WrappedKey } from '@ameen/kernel';
import type { KvBackend } from '../backend.js';
import { Ring, type UnknownKeyId } from './ring.js';
import { storeKeyVault } from './store-vault.js';

/** The namespace the wrapped keys are in. Nothing reaches it through the storage port. */
export const KEYS_NAMESPACE = 'store.keys';
export const DATA = 'data';
const KEY_BYTES = 32;
/** So many key ids that are not in the list are looked for, for one tenant, within the time keys are kept. */
const MAX_MISSED = 4;

export interface SealingPlan {
  /** The top-level fields of a collection that stay readable, because its documents are found and ordered by them. `all`: every one. */
  indexed(collection: string): readonly string[] | 'all';
}

export interface SealingOptions {
  /**
   * The key service. `inStore`: the wrapping keys of tenants are kept among their own rows, sealed under these keys of the deployment (the first seals), or as they are when there is none.
   * `adoptUnsealed`: keys that were kept as they are, from a time without a key of the deployment, are taken and sealed. Otherwise such a row is refused.
   * `onError`: told when a key could not be sealed again under the first key of the deployment, so that the earlier one is still needed.
   */
  readonly keys: KeyServicePort | { readonly inStore: readonly AeadKey[]; readonly adoptUnsealed?: boolean; readonly onError?: (error: unknown) => void };
  readonly plan?: SealingPlan;
  /** How long this node uses unwrapped keys before it asks the key service again. Default: 30 seconds. */
  readonly cacheMs?: number;
  /** A data key older than this is replaced by a new one for what is written from then on. Default: 90 days; 0: never. */
  readonly rotateAfterMs?: number;
  /** How long the key service is waited for before the call is refused as `unavailable`. Default: 10 seconds. */
  readonly keyServiceTimeoutMs?: number;
  readonly crypto?: CryptoRegistry;
}

interface StoredKey {
  readonly wrapped: WrappedKey;
  readonly madeAt: string;
}

/** As it is stored. `first` is the key keyed digests are made with. */
interface KeyList {
  readonly v: 1;
  readonly first: string;
  readonly current: string;
  readonly keys: Readonly<Record<string, StoredKey>>;
}

/** What the keys need to know of the rows, and do to them. */
export interface RowsOfTenants {
  /** Deletes the namespace of the keys for a tenant that is being erased, under the mark of that erasure. */
  eraseKeys(tenantId: TenantId, mark: string): Promise<void>;
  /** Whether the tenant holds anything that could have been sealed: asked once, when its first key is made. */
  holds(tenantId: TenantId): Promise<boolean>;
}

/**
 * A tenant whose first key is made while it holds nothing gets keys whose ids end like this. The id
 * of a key is authenticated by the key service when it is unwrapped, so nobody who can only write
 * rows makes such a tenant into one that takes rows that are not sealed.
 */
const FROM_THE_START = 's';
const isStrict = (list: KeyList): boolean => Object.keys(list.keys).some((keyId) => keyId.endsWith(FROM_THE_START));

export interface Loaded {
  readonly ring: Ring;
  readonly first: string;
}

/** The same service, of which no call is waited for longer than this: a key service that does not answer is one that is away. */
function inTime(service: KeyServicePort, ms: number): KeyServicePort {
  const limited = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A): Promise<R> =>
    new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'sealed store: the key service did not answer in time')), ms);
      Promise.resolve().then(() => call(...args)).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  return {
    wrap: limited((...args) => service.wrap(...args)),
    unwrap: limited((...args) => service.unwrap(...args)),
    current: limited((...args) => service.current(...args)),
    rotate: limited((...args) => service.rotate(...args)),
    destroy: limited((...args) => service.destroy(...args)),
  };
}

export class Keyrings {
  readonly #kv: KvBackend;
  readonly #service: KeyServicePort;
  readonly #crypto: CryptoRegistry;
  readonly #clock: Clock;
  readonly #cacheMs: number;
  readonly #rotateAfterMs: number;
  readonly #onError: (error: unknown) => void;
  readonly #loaded = new Map<string, Promise<Loaded>>();
  readonly #missed = new Map<string, { since: number; readonly ids: Set<string>; again?: Promise<Loaded> }>();
  readonly #eraseKeys: RowsOfTenants['eraseKeys'] | undefined;
  readonly #holds: RowsOfTenants['holds'];

  constructor(kv: KvBackend, options: SealingOptions, clock: Clock | undefined, onError: (error: unknown) => void, { eraseKeys, holds }: RowsOfTenants) {
    this.#kv = kv;
    this.#holds = holds;
    this.#eraseKeys = 'inStore' in options.keys ? eraseKeys : undefined;
    const service = 'inStore' in options.keys ? createLocalKeyService(storeKeyVault(kv, options.keys.inStore, options.keys.adoptUnsealed, options.keys.onError), { name: 'store', ...(options.crypto ? { crypto: options.crypto } : {}) }) : options.keys;
    this.#service = inTime(service, options.keyServiceTimeoutMs ?? 10_000);
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#clock = clock ?? systemClock;
    this.#cacheMs = options.cacheMs ?? 30_000;
    this.#rotateAfterMs = options.rotateAfterMs ?? 90 * 86_400_000;
    this.#onError = onError;
  }

  /** The keys of a tenant for a purpose. They are made when the tenant has none. */
  async load(tenantId: TenantId, purpose: string = DATA): Promise<Loaded> {
    const name = `${tenantId}\n${purpose}`;
    const known = this.#loaded.get(name);
    if (known) {
      // Whoever waited for a load that failed is told so: only a call that comes afterwards tries again.
      const found = await known;
      if (this.#clock.now() - found.ring.loadedAt < this.#cacheMs) return found;
      if (this.#loaded.get(name) === known) this.#loaded.delete(name);
      return this.load(tenantId, purpose);
    }
    return this.#keep(name, this.#read(tenantId, purpose, false));
  }

  #keep(name: string, loading: Promise<Loaded>): Promise<Loaded> {
    this.#loaded.set(name, loading);
    loading.catch(() => {
      if (this.#loaded.get(name) === loading) this.#loaded.delete(name);
    });
    return loading;
  }

  /**
   * After something did not open because its key id is not among the keys this node loaded: the
   * list is read once more, since another node may have made a key. `undefined` when that was
   * done for this id already, or too often for the tenant within the time keys are kept: a row
   * with a made-up key id costs one reading of the list, not one for each time it is read.
   */
  async reloaded(tenantId: TenantId, { keyId }: UnknownKeyId, purpose: string = DATA): Promise<Loaded | undefined> {
    const name = `${tenantId}\n${purpose}`;
    const now = this.#clock.now();
    let missed = this.#missed.get(name);
    if (!missed || now - missed.since >= this.#cacheMs || now < missed.since) this.#missed.set(name, (missed = { since: now, ids: new Set() }));
    // One reading for all who miss a key at the same moment.
    if (missed.again) return missed.again;
    if (missed.ids.has(keyId) || missed.ids.size >= MAX_MISSED) return undefined;
    missed.ids.add(keyId);
    const again = this.#keep(name, this.#read(tenantId, purpose, false));
    missed.again = again;
    try {
      const loaded = await again;
      if (loaded.ring.has(keyId)) missed.ids.delete(keyId);
      return loaded;
    } finally {
      delete missed.again;
    }
  }

  /** Whether the keys of the tenant open. No key is made and nothing is written: for whoever looks at a copy. */
  async opens(tenantId: TenantId): Promise<boolean> {
    const row = await this.#kv.get(tenantId, KEYS_NAMESPACE, DATA);
    if (!row) return true;
    try {
      await this.#unwrap(tenantId, DATA, JSON.parse(row.value) as KeyList);
      return true;
    } catch (error) {
      if (isPlatformError(error) && error.code === ErrorCodes.CREDENTIAL_MISSING) return false;
      throw error;
    }
  }

  /** A new data key for what is written from now on. */
  async rotate(tenantId: TenantId, purpose: string = DATA): Promise<void> {
    await this.#keep(`${tenantId}\n${purpose}`, this.#read(tenantId, purpose, true));
  }

  forget(tenantId: TenantId): void {
    for (const name of [...this.#loaded.keys()]) if (name.startsWith(`${tenantId}\n`)) this.#loaded.delete(name);
    for (const name of [...this.#missed.keys()]) if (name.startsWith(`${tenantId}\n`)) this.#missed.delete(name);
  }

  /** After this nothing that was sealed for the tenant opens, here or in any copy. */
  async destroy(tenantId: TenantId, mark: string): Promise<void> {
    try {
      // Keys that lie among the tenant's rows: nothing but its erasure deletes there now, so they go as its first rows. The service then finds none, or says that one is left.
      await this.#eraseKeys?.(tenantId, mark);
      await this.#service.destroy(platformScope(), tenantId);
    } finally {
      // Also when the service did it and its answer was lost.
      this.forget(tenantId);
    }
  }

  async #read(tenantId: TenantId, purpose: string, rotate: boolean): Promise<Loaded> {
    for (let attempt = 0; ; attempt += 1) {
      const row = await this.#kv.get(tenantId, KEYS_NAMESPACE, purpose);
      try {
        if (!row) return await this.#unwrap(tenantId, purpose, await this.#begin(tenantId, purpose));
        const list = JSON.parse(row.value) as KeyList;
        // Before anything is done to the list: a node whose key service does not open it changes nothing in it.
        const loaded = await this.#unwrap(tenantId, purpose, list);
        const next = await this.#due(tenantId, purpose, list, rotate);
        return next === list ? loaded : await this.#unwrap(tenantId, purpose, await this.#store(tenantId, purpose, next, row.version));
      } catch (error) {
        // Another node wrote the list first: its list is the one.
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT || attempt >= 4) throw error;
      }
    }
  }

  async #newKey(tenantId: TenantId, purpose: string, keyId: string): Promise<StoredKey> {
    const wrapped = await this.#service.wrap(tenantScope(tenantId), { purpose, keyId }, this.#crypto.randomBytes(KEY_BYTES));
    return { wrapped, madeAt: isoTimestamp(this.#clock) };
  }

  async #store(tenantId: TenantId, purpose: string, list: KeyList, ifVersion: number): Promise<KeyList> {
    await this.#kv.write(tenantId, KEYS_NAMESPACE, purpose, ifVersion, () => ({ value: JSON.stringify(list), expiresAt: null }));
    return list;
  }

  async #begin(tenantId: TenantId, purpose: string): Promise<KeyList> {
    const first = `${purpose}-1${purpose === DATA && !(await this.#holds(tenantId)) ? FROM_THE_START : ''}`;
    const key = await this.#newKey(tenantId, purpose, first);
    try {
      return await this.#store(tenantId, purpose, { v: 1, first, current: first, keys: { [first]: key } }, 0);
    } catch (error) {
      // A write that came late for a tenant that is being erased, or was: the key service has made a key for it again, which must not stay.
      if (isPlatformError(error) && error.code === ErrorCodes.NOT_FOUND) await this.#service.destroy(platformScope(), tenantId).catch(this.#onError);
      throw error;
    }
  }

  /** The list after what is due was done to it: a new key by age or on request, and keys wrapped again under a newer wrapping key. */
  async #due(tenantId: TenantId, purpose: string, list: KeyList, rotate: boolean): Promise<KeyList> {
    try {
      let next = list;
      const age = this.#clock.now() - Date.parse(list.keys[list.current]?.madeAt ?? '');
      if (rotate || (purpose === DATA && this.#rotateAfterMs > 0 && age >= this.#rotateAfterMs)) {
        const keyId = `${purpose}-${Object.keys(list.keys).length + 1}${isStrict(list) ? FROM_THE_START : ''}`;
        next = { ...next, current: keyId, keys: { ...next.keys, [keyId]: await this.#newKey(tenantId, purpose, keyId) } };
      }
      return await this.#rewrapped(tenantId, purpose, next);
    } catch (error) {
      // What is due waits for the next time. A request for a new key is told.
      if (rotate) throw error;
      this.#onError(error);
      return list;
    }
  }

  async #rewrapped(tenantId: TenantId, purpose: string, list: KeyList): Promise<KeyList> {
    const scope = tenantScope(tenantId);
    const now = await this.#service.current(scope);
    const old = Object.entries(list.keys).filter(([, key]) => now !== undefined && key.wrapped.by !== now);
    if (old.length === 0) return list;
    const keys: Record<string, StoredKey> = { ...list.keys };
    for (const [keyId, key] of old) {
      const use = { purpose, keyId };
      keys[keyId] = { ...key, wrapped: await this.#service.wrap(scope, use, await this.#service.unwrap(scope, use, key.wrapped)) };
    }
    return { ...list, keys };
  }

  async #unwrap(tenantId: TenantId, purpose: string, list: KeyList): Promise<Loaded> {
    const scope = tenantScope(tenantId);
    const keys = new Map<string, Uint8Array>();
    for (const [keyId, key] of Object.entries(list.keys)) keys.set(keyId, await this.#service.unwrap(scope, { purpose, keyId }, key.wrapped));
    return { ring: new Ring(tenantId, list.current, keys, this.#crypto, this.#clock.now(), purpose === DATA && isStrict(list)), first: list.first };
  }
}
