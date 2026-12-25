import { systemClock, type StoragePort } from '@ameen/kernel';
import type { Backend } from '../backend.js';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import type { StorePlatformPort } from '../front/platform.js';
import { SerialQueue } from '../front/queue.js';
import { PLATFORM, roomOf } from '../front/waiting.js';
import { memoryBlobs, memoryDocuments, memoryEvents, memoryKv } from './records.js';
import { memoryHoldings, memoryJobs, memoryPlatform, memoryVectors } from './work.js';

/** The same backend, one call at a time: a long run of calls that need no I/O would otherwise hold up everything else in the process. */
function inTurn(backend: Backend, queue: SerialQueue): Backend {
  const parts = Object.entries(backend).map(([part, methods]: [string, object]) => {
    const wrapped = Object.entries(methods).map(([name, method]: [string, (...args: unknown[]) => Promise<unknown>]) =>
      [name, part === 'platform' && name === 'close' ? method : (...args: unknown[]) => queue.run(part === 'platform' ? PLATFORM : String(args[0]), () => method(...args))]);
    return [part, Object.fromEntries(wrapped)];
  });
  return Object.fromEntries(parts) as Backend;
}

/** Keeps everything in this process and forgets it at the end: for development, tests and the offline default. */
export class MemoryStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: StorePlatformPort;

  constructor(options: StoreOptions = {}) {
    const clock = options.clock ?? systemClock;
    const [kv, events, jobs] = [memoryKv(clock), memoryEvents(clock), memoryJobs(clock)];
    const [documents, vectors, blobs] = [memoryDocuments(clock), memoryVectors(), memoryBlobs(clock)];
    const queue = new SerialQueue(roomOf(options));
    const backend: Backend = {
      kv,
      documents,
      events,
      jobs,
      vectors,
      blobs,
      holdings: memoryHoldings({ kv, documents, events, jobs, vectors, blobs }),
      platform: { ...memoryPlatform(jobs), sweepExpired: async (limit) => kv.sweep(limit), async ready() {}, close: (force) => queue.close(force) },
    };
    const { storage, platform } = openFront(inTurn(backend, queue), events, options);
    this.storage = storage;
    this.platform = platform;
  }
}
