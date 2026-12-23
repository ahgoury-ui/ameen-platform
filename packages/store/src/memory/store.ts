import { systemClock, type PlatformStoragePort, type StoragePort } from '@ameen/kernel';
import type { Backend } from '../backend.js';
import { closed } from '../front/checks.js';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import { memoryBlobs, memoryDocuments, memoryEvents, memoryKv } from './records.js';
import { memoryJobs, memoryPlatform, memoryVectors } from './work.js';

/** Keeps everything in this process and forgets it at the end: for development, tests and the offline default. */
export class MemoryStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: PlatformStoragePort;

  constructor(options: StoreOptions = {}) {
    const clock = options.clock ?? systemClock;
    const jobs = memoryJobs(clock);
    let open = true;
    const guard = <T extends object>(part: T): T =>
      new Proxy(part, {
        get(target, name, receiver) {
          if (!open && name !== 'close') throw closed();
          return Reflect.get(target, name, receiver);
        },
      });
    const backend: Backend = {
      kv: guard(memoryKv(clock)),
      documents: guard(memoryDocuments(clock)),
      events: guard(memoryEvents(clock)),
      jobs: guard(jobs),
      vectors: guard(memoryVectors()),
      blobs: guard(memoryBlobs(clock)),
      platform: guard({
        ...memoryPlatform(jobs),
        async ready() {},
        async close() {
          open = false;
        },
      }),
    };
    const { storage, platform } = openFront(backend, undefined, options);
    this.storage = storage;
    this.platform = platform;
  }
}
