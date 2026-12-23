import { createIdGenerator, toPlatformError, type Clock, type IdGenerator, type PlatformError, type PlatformStoragePort, type StoragePort } from '@ameen/kernel';
import type { Backend } from '../backend.js';
import { ChangeFeed, type ChangeSource, type ErrorHandler } from '../changes.js';
import { DEFAULT_LIMITS, type StoreLimits } from './checks.js';
import { platformFront } from './platform.js';
import { documentFront, eventFront, keyValueFront, type FrontParts } from './records.js';
import { blobFront, jobFront, vectorFront } from './work.js';

/** What every adapter gives: tenant data through one port, the few platform operations through the other. */
export interface StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: PlatformStoragePort;
}

/** Settings every adapter takes. */
export interface StoreOptions {
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly limits?: Partial<StoreLimits>;
  /** Failures with no caller to receive them: a throwing listener, a lost notification connection. Default: a process warning with the code. */
  readonly onError?: (error: PlatformError) => void;
}

export function errorHandler(options: StoreOptions): ErrorHandler {
  const report = options.onError ?? ((error) => process.emitWarning(`store background failure: ${error.code}`));
  return (error) => report(toPlatformError(error));
}

/** Puts the shared checks and conversions in front of a backend. */
export function openFront(backend: Backend, source: ChangeSource | undefined, options: StoreOptions): StoreAdapter & { readonly feed: ChangeFeed } {
  const onError = errorHandler(options);
  const feed = new ChangeFeed(source, onError);
  const parts: FrontParts = { backend, feed, onError, limits: { ...DEFAULT_LIMITS, ...options.limits } };
  const storage: StoragePort = Object.freeze({
    kv: Object.freeze(keyValueFront(parts)),
    documents: Object.freeze(documentFront(parts)),
    events: Object.freeze(eventFront(parts)),
    jobs: Object.freeze(jobFront(parts, options.ids ?? createIdGenerator(options.clock ? { clock: options.clock } : {}))),
    vectors: Object.freeze(vectorFront(parts)),
    blobs: Object.freeze(blobFront(parts)),
  });
  return { storage, platform: Object.freeze(platformFront(parts)), feed };
}
