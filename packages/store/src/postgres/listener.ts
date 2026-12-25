import type pg from 'pg';
import type { ErrorHandler } from '../front/lifecycle.js';
import { connectionConfig, loadDriver, translate } from './driver.js';

export const CHANNEL = 'ameen_changes';
const FIRST_RETRY_MS = 100;
const LAST_RETRY_MS = 5_000;
const LISTEN_WITHIN_MS = 10_000;

/**
 * One connection that hears when any node appended something. PostgreSQL has no permissions on
 * channels: every role that can connect can send on this one and listen to it. So our own
 * notifications say nothing but that something happened, and whatever arrives, from whomever, is
 * taken as no more than that: the feed then looks into the database.
 *
 * When the connection breaks it reconnects by itself; `active` is false meanwhile, and the feed
 * looks at intervals instead.
 */
export class NoticeListener {
  #client: pg.Client | undefined;
  #active = false;
  #started = false;
  #stopped = false;
  #retryMs = FIRST_RETRY_MS;
  #timer: NodeJS.Timeout | undefined;
  #connecting: Promise<void> = Promise.resolve();

  constructor(
    private readonly url: string,
    /** Called for every notification, and when listening starts or ends: appends may have been missed around then. */
    private readonly wake: () => void,
    private readonly onError: ErrorHandler,
  ) {}

  get active(): boolean {
    return this.#active;
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#connecting = this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#connecting;
    this.#active = false;
    await this.#client?.end().catch(() => undefined);
  }

  async #connect(): Promise<void> {
    try {
      const driver = await loadDriver();
      const client = new driver.Client(connectionConfig(driver, this.url, 'ameen-listener', LISTEN_WITHIN_MS));
      // `end` follows every `error`, and handles it; without this handler the process would stop.
      client.on('error', () => undefined);
      client.on('notification', () => this.wake());
      client.on('end', () => this.#lost(client));
      this.#client = client;
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      if (this.#client !== client) return;
      this.#active = true;
      this.#retryMs = FIRST_RETRY_MS;
      this.wake();
    } catch (error) {
      this.onError(translate(error));
      const client = this.#client;
      if (!client) return this.#retry();
      await client.end().catch(() => undefined);
      this.#lost(client);
    }
  }

  #lost(client: pg.Client): void {
    if (this.#client !== client || this.#stopped) return;
    this.#client = undefined;
    if (this.#active) {
      this.#active = false;
      this.wake();
    }
    this.#retry();
  }

  #retry(): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => (this.#connecting = this.#connect()), this.#retryMs);
    this.#timer.unref();
    this.#retryMs = Math.min(this.#retryMs * 2, LAST_RETRY_MS);
  }
}
