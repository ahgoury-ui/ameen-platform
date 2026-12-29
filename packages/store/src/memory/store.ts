import { systemClock, type StoragePort } from '@ameen/kernel';
import type { StoreKeys } from '../sealed/tenant-keys.js';
import type { Backend, BlobBackend, DocumentBackend, EventBackend, JobBackend, KvBackend, VectorBackend } from '../backend.js';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import type { StorePlatformPort } from '../front/platform.js';
import type { ChangeSource } from '../changes.js';
import { SerialQueue } from '../front/queue.js';
import { PLATFORM, roomOf } from '../front/waiting.js';
import { memoryBlobs, memoryDocuments, memoryEvents, memoryKv } from './records.js';
import { Erasures, memoryHoldings, memoryJobs, memoryPlatform, memoryVectors } from './work.js';

/** The same backend, one call at a time: a long run of calls that need no I/O would otherwise hold up everything else in the process. */
function inTurn(backend: Backend, queue: SerialQueue): Backend {
  const parts = Object.entries(backend).map(([part, methods]: [string, object]) => {
    const wrapped = Object.entries(methods).map(([name, method]: [string, (...args: unknown[]) => Promise<unknown>]) =>
      [name, part === 'platform' && name === 'close' ? method : (...args: unknown[]) => queue.run(part === 'platform' ? PLATFORM : String(args[0]), () => method(...args))]);
    return [part, Object.fromEntries(wrapped)];
  });
  return Object.fromEntries(parts) as Backend;
}

/** The rows of a memory store and what tells of appended events. Tests put two fronts onto one of these, as two nodes or to see the rows as they are kept. */
export function memoryBackend(options: StoreOptions = {}): { readonly backend: Backend; readonly source: ChangeSource } {
  const clock = options.clock ?? systemClock;
  const [kv, events, jobs] = [memoryKv(clock), memoryEvents(clock), memoryJobs(clock)];
  const [documents, vectors, blobs] = [memoryDocuments(clock), memoryVectors(), memoryBlobs(clock)];
  const [queue, erasures] = [new SerialQueue(roomOf(options)), new Erasures()];
  const backend: Backend = {
    kv: erasures.guard<KvBackend>(kv, ['write', 'delete']),
    documents: erasures.guard<DocumentBackend>(documents, ['put', 'delete']),
    events: erasures.guard<EventBackend>(events, ['append', 'trim']),
    jobs: erasures.guard<JobBackend>(jobs, ['enqueue', 'lease', 'held', 'settle', 'purge']),
    vectors: erasures.guard<VectorBackend>(vectors, ['upsert', 'delete']),
    blobs: erasures.guard<BlobBackend>(blobs, ['put', 'delete']),
    holdings: memoryHoldings({ kv, documents, events, jobs, vectors, blobs }, erasures),
    platform: { ...memoryPlatform(jobs, erasures), sweepExpired: async (limit) => kv.sweep(limit), async ready() {}, close: (force) => queue.close(force) },
  };
  return { backend: inTurn(backend, queue), source: events };
}

/** Keeps everything in this process and forgets it at the end: for development, tests and the offline default. */
export class MemoryStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: StorePlatformPort;
  readonly keys?: StoreKeys;

  constructor(options: StoreOptions = {}) {
    const { backend, source } = memoryBackend(options);
    const { storage, platform, keys } = openFront(backend, source, options);
    this.storage = storage;
    this.platform = platform;
    if (keys) this.keys = keys;
  }
}
