import { systemClock, type PlatformStoragePort, type StoragePort } from '@ameen/kernel';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import { MAX_WAITING_CALLS } from '../front/queue.js';
import { sqlBackend } from '../sql/work.js';
import { SqliteDatabase } from './database.js';

export interface SqliteStoreOptions extends StoreOptions {
  /** The database file. Created when missing; its directory must exist and be on a local disk. */
  readonly path: string;
  /** How often to look for events appended by other processes, while someone is listening. */
  readonly pollMs?: number;
  /** Default true. `false` does not wait for the disk: only for tests, as a power cut can then damage the file. */
  readonly durable?: boolean;
}

/** One file, for a single machine. The file is opened on first use; call `platform.migrate` before serving. */
export class SqliteStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: PlatformStoragePort;

  constructor(options: SqliteStoreOptions) {
    const database = new SqliteDatabase({ path: options.path, clock: options.clock ?? systemClock, pollMs: options.pollMs ?? 500, durable: options.durable ?? true, maxWaitingCalls: options.maxWaitingCalls ?? MAX_WAITING_CALLS });
    const { storage, platform } = openFront(sqlBackend(database), database, options);
    this.storage = storage;
    this.platform = platform;
  }
}
