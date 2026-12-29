import type { StoragePort } from '@ameen/kernel';
import type { StoreKeys } from '../sealed/tenant-keys.js';
import type { ChangeFeed } from '../changes.js';
import { errorHandler, openFront, type StoreAdapter, type StoreOptions } from '../front/index.js';
import type { StorePlatformPort } from '../front/platform.js';
import { roomOf } from '../front/waiting.js';
import { sqlBackend } from '../sql/work.js';
import { PostgresDatabase } from './database.js';
import type { VectorSearch } from './session.js';

export interface PostgresStoreOptions extends StoreOptions {
  /** Connection string. For serving: a member of `ameen_app`. For `migrate`: the owner role. */
  readonly url: string;
  readonly poolSize?: number;
  /** How often to look for appended events while the notification connection is down. */
  readonly pollMs?: number;
  readonly statementTimeoutMs?: number;
  /** Default: pgvector when the extension is installed. `brute-force` computes in plain SQL regardless. */
  readonly vectorSearch?: VectorSearch;
}

/** The production store, for any number of nodes. Connects, and loads the driver, on first use. */
export class PostgresStore implements StoreAdapter {
  readonly storage: StoragePort;
  readonly platform: StorePlatformPort;
  readonly keys?: StoreKeys;

  constructor(options: PostgresStoreOptions) {
    let feed: ChangeFeed | undefined;
    const settings = {
      url: options.url, poolSize: options.poolSize ?? 10, clock: options.clock, pollMs: options.pollMs ?? 1_000,
      statementTimeoutMs: options.statementTimeoutMs ?? 30_000, vectorSearch: options.vectorSearch, room: roomOf(options),
    };
    const database = new PostgresDatabase(settings, () => feed?.wake(), errorHandler(options));
    const front = openFront(sqlBackend(database), database, options);
    feed = front.feed;
    this.storage = front.storage;
    this.platform = front.platform;
    if (front.keys) this.keys = front.keys;
  }
}
