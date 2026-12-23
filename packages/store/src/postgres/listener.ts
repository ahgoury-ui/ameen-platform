import type pg from 'pg';
import type { Change, ErrorHandler } from '../changes.js';
import { connectionConfig, loadDriver, translate } from './driver.js';

export const CHANNEL = 'ameen_changes';
const FIRST_RETRY_MS = 100;
const LAST_RETRY_MS = 5_000;

export const encodeNotice = ({ tenantId, stream, sequence }: Change): string => JSON.stringify([tenantId, stream, sequence]);

/** Anyone who can connect can notify, so a payload that does not fit is ignored. The feed's poll finds what matters. */
function decodeNotice(payload: string | undefined): Change | undefined {
  try {
    const [tenantId, stream, sequence] = JSON.parse(payload ?? '') as unknown[];
    if (typeof tenantId === 'string' && typeof stream === 'string' && Number.isSafeInteger(sequence)) return { tenantId, stream, sequence: sequence as number };
  } catch {
    // Not ours.
  }
  return undefined;
}

/**
 * One connection that listens for appends made by any node. When it breaks it reconnects by
 * itself; `active` is false meanwhile, and the feed polls instead.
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
    private readonly onChange: (change: Change) => void,
    /** Called when listening starts or ends: appends may have been missed around then. */
    private readonly onSwitch: () => void,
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
      const client = new driver.Client(connectionConfig(driver, this.url, 'ameen-listener'));
      // `end` follows every `error`, and handles it; without this handler the process would stop.
      client.on('error', () => undefined);
      client.on('notification', ({ payload }) => {
        const change = decodeNotice(payload);
        if (change) this.onChange(change);
      });
      client.on('end', () => this.#lost(client));
      this.#client = client;
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      if (this.#client !== client) return;
      this.#active = true;
      this.#retryMs = FIRST_RETRY_MS;
      this.onSwitch();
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
      this.onSwitch();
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
