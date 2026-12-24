import { systemClock, type PlatformStoragePort, type StoragePort } from '@ameen/kernel';
import type { Backend } from '../backend.js';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import { memoryBlobs, memoryDocuments, memoryEvents, memoryKv } from './records.js';
import { memoryJobs, memoryPlatform, memoryVectors } from './work.js';

/** Keeps everything in this process and forgets it at the end: for development, tests and the offline default. */
export class MemoryStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: PlatformStoragePort;

  constructor(options: StoreOptions = {}) {
    const clock = options.clock ?? systemClock;
    const [kv, events, jobs] = [memoryKv(clock), memoryEvents(clock), memoryJobs(clock)];
    const backend: Backend = {
      kv,
      documents: memoryDocuments(clock),
      events,
      jobs,
      vectors: memoryVectors(),
      blobs: memoryBlobs(clock),
      platform: { ...memoryPlatform(jobs), sweepExpired: async (limit) => kv.sweep(limit), async ready() {}, async close() {} },
    };
    const { storage, platform } = openFront(backend, events, options);
    this.storage = storage;
    this.platform = platform;
  }
}
