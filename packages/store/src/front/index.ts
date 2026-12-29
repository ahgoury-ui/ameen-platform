import { assertPlatformScope, createIdGenerator, toPlatformError, type Clock, type IdGenerator, type PlatformError, type PlatformStoragePort, type StoragePort, type TenantKeysPort } from '@ameen/kernel';
import type { Backend } from '../backend.js';
import { ChangeFeed, type ChangeSource } from '../changes.js';
import { DEFAULT_LIMITS, type StoreLimits } from './checks.js';
import { DRAIN_TIMEOUT_MS, Housekeeper, Lifecycle, type ErrorHandler } from './lifecycle.js';
import { platformFront, type StorePlatformPort } from './platform.js';
import { documentFront, eventFront, keyValueFront, type FrontParts } from './records.js';
import { holdingFront } from './holdings.js';
import { blobFront, jobFront, vectorFront } from './work.js';
import { sealedBackend } from '../sealed/backend.js';
import { tenantKeys } from '../sealed/tenant-keys.js';
import type { SealingOptions } from '../sealed/keyrings.js';

/** What every adapter gives: tenant data through one port, the few platform operations through the other. */
export interface StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: StorePlatformPort;
  /** The keys the store keeps for each tenant. Only a store that seals has them. */
  readonly keys?: TenantKeysPort;
}

/** Settings every adapter takes. */
export interface StoreOptions {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly limits?: Partial<StoreLimits>;
  /** How often expired key-value entries are deleted. Default: every minute. */
  readonly sweepMs?: number;
  /** How long `close` lets accepted calls finish before it gives them up as `unavailable`. Default: 20 seconds. */
  readonly drainTimeoutMs?: number;
  /** How many calls may wait for the database or for each other. More are refused at once as `unavailable`, which is retryable. Default: 5000. */
  readonly maxWaitingCalls?: number;
  /** How much of that one tenant may take: more than 0, at most 1. Default: a quarter. */
  readonly tenantShare?: number;
  /** Least time from the start of one look for appended events to the next: 0 to 500 ms. Default: 20. */
  readonly lookGapMs?: number;
  /** Failures with no caller to receive them: a throwing listener, a lost notification connection. Default: a process warning with the code. */
  readonly onError?: (error: PlatformError) => void;
  /** Seals what is stored under a key per tenant, wrapped by this key service. Without it rows are kept readable: for tests of the backends. */
  readonly sealing?: SealingOptions;
}

export function errorHandler(options: StoreOptions): ErrorHandler {
  const report = options.onError ?? ((error) => process.emitWarning(`store background failure: ${error.code}`));
  return (error) => report(toPlatformError(error));
}

/** Puts the shared checks and conversions in front of a backend. */
export function openFront(plain: Backend, source: ChangeSource, options: StoreOptions): StoreAdapter & { readonly feed: ChangeFeed } {
  const onError = errorHandler(options);
  const sealed = options.sealing && sealedBackend(plain, options.sealing, options.clock, onError);
  const backend = sealed?.backend ?? plain;
  const feed = new ChangeFeed(source, onError, options.lookGapMs);
  const parts: FrontParts = { backend, feed, onError, limits: { ...DEFAULT_LIMITS, ...options.limits } };
  const keeper = new Housekeeper((limit) => backend.platform.sweepExpired(limit), options.sweepMs ?? 60_000, onError);
  const life = new Lifecycle(() => keeper.start());
  const storage: StoragePort = life.guard({
    kv: keyValueFront(parts),
    documents: documentFront(parts),
    events: eventFront(parts),
    jobs: jobFront(parts, options.ids ?? createIdGenerator(options.clock ? { clock: options.clock } : {})),
    vectors: vectorFront(parts),
    blobs: blobFront(parts),
    holdings: holdingFront(parts),
  });
  const platform: StorePlatformPort = Object.freeze({
    ...life.guard(platformFront(parts)),
    // Not counted among the calls it waits for.
    async close(scope: Parameters<PlatformStoragePort['close']>[0]) {
      assertPlatformScope(scope);
      const quiet = async (): Promise<void> => void (await Promise.all([feed.close(), keeper.stop()]));
      await life.close({ quiet, end: (force) => backend.platform.close(force) }, options.drainTimeoutMs ?? DRAIN_TIMEOUT_MS);
    },
  });
  return { storage, platform, feed, ...(sealed ? { keys: life.guard(tenantKeys(sealed.keyrings, options.sealing?.crypto)) } : {}) };
}
