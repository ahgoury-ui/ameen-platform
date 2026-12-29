import { systemClock, type StoragePort } from '@ameen/kernel';
import type { StoreKeys } from '../sealed/tenant-keys.js';
import { openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import type { StorePlatformPort } from '../front/platform.js';
import { roomOf } from '../front/waiting.js';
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
  readonly platform: StorePlatformPort;
  readonly keys?: StoreKeys;

  constructor(options: SqliteStoreOptions) {
    const database = new SqliteDatabase({ path: options.path, clock: options.clock ?? systemClock, pollMs: options.pollMs ?? 500, durable: options.durable ?? true, room: roomOf(options) });
    const { storage, platform, keys } = openFront(sqlBackend(database), database, options);
    this.storage = storage;
    this.platform = platform;
    if (keys) this.keys = keys;
  }
}
