import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type pg from 'pg';
import { closed } from '../front/checks.js';
import type { ErrorHandler } from '../front/lifecycle.js';
import { connectionConfig, loadDriver, translate } from './driver.js';

interface Waiter {
  resolve(): void;
  reject(error: PlatformError): void;
}

export interface ConnectionSettings {
  readonly url: string;
  readonly poolSize: number;
  readonly statementTimeoutMs: number;
}

/**
 * Lends connections, at most `poolSize` at a time. Callers wait here and not inside the driver's
 * pool: that one fails its waiters when it is ended, and cannot be told to give up lent connections.
 */
export class Connections {
  readonly #lent = new Set<pg.PoolClient>();
  readonly #waiting = new Set<Waiter>();
  #free: number;
  #pool: Promise<pg.Pool> | undefined;
  #abandoned = false;

  constructor(
    private readonly settings: ConnectionSettings,
    private readonly onError: ErrorHandler,
  ) {
    this.#free = settings.poolSize;
  }

  /** Lends a connection and takes it back clean: after a failure it is rolled back, or dropped if that fails too. */
  async lend<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    await this.#slot();
    try {
      return await this.#withClient(work);
    } catch (error) {
      throw translate(error);
    } finally {
      // A waiter takes over the place directly, so nobody overtakes it.
      const [next] = this.#waiting;
      if (next) next.resolve();
      else this.#free += 1;
    }
  }

  /** `force`: breaks the connections that are lent out, so that their work fails now. */
  async close(force: boolean): Promise<void> {
    if (force) {
      this.#abandoned = true;
      for (const waiter of [...this.#waiting]) waiter.reject(closed());
      for (const client of this.#lent) void (client as unknown as pg.Client).end().catch(() => undefined);
    }
    const pool = await this.#pool?.catch(() => undefined);
    await pool?.end();
  }

  async #slot(): Promise<void> {
    if (this.#abandoned) throw closed();
    if (this.#free > 0) {
      this.#free -= 1;
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    let waiter: Waiter | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        waiter = { resolve, reject };
        this.#waiting.add(waiter);
        const { statementTimeoutMs } = this.settings;
        timer = setTimeout(() => reject(new PlatformError(ErrorCodes.UNAVAILABLE, `no database connection became free within ${statementTimeoutMs} ms`)), statementTimeoutMs);
      });
    } finally {
      clearTimeout(timer);
      if (waiter) this.#waiting.delete(waiter);
    }
  }

  async #withClient<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    this.#pool ??= this.#openPool();
    const client = await (await this.#pool).connect();
    let broken: Error | undefined;
    // While lent out, a dying connection reports to the client, not to the pool.
    const onError = (error: Error): void => void (broken = error);
    client.on('error', onError);
    this.#lent.add(client);
    try {
      if (this.#abandoned) throw closed();
      return await work(client);
    } catch (error) {
      await client.query('ROLLBACK').catch((failure: Error) => (broken = failure));
      throw error;
    } finally {
      this.#lent.delete(client);
      client.off('error', onError);
      client.release(broken ?? this.#abandoned);
    }
  }

  async #openPool(): Promise<pg.Pool> {
    const driver = await loadDriver();
    const pool = new driver.Pool({ ...connectionConfig(driver, this.settings.url, 'ameen-store'), max: this.settings.poolSize });
    // A connection that breaks while idle leaves the pool by itself; the next call opens another.
    pool.on('error', (error) => this.onError(translate(error)));
    return pool;
  }
}
