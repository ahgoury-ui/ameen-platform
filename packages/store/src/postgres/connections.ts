import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type pg from 'pg';
import { closed } from '../front/checks.js';
import type { ErrorHandler } from '../front/lifecycle.js';
import { WaitingRoom, type Room } from '../front/waiting.js';
import { ANSWER_MARGIN_MS, connectionConfig, isUnanswered, loadDriver, translate } from './driver.js';

interface Waiter {
  readonly tenantId: string;
  resolve(): void;
  reject(error: PlatformError): void;
  readonly timer: NodeJS.Timeout;
}

export interface ConnectionSettings {
  readonly url: string;
  readonly poolSize: number;
  readonly statementTimeoutMs: number;
  readonly room: Room;
}

/**
 * Lends connections, at most `poolSize` at a time. Callers wait here and not inside the driver's
 * pool, tenant by tenant in turn: that one serves in order of arrival, fails its waiters when it is ended, and cannot be told to give up lent connections.
 */
export class Connections {
  readonly #lent = new Set<pg.PoolClient>();
  readonly #waiting: WaitingRoom<Waiter>;
  #free: number;
  #pool: Promise<pg.Pool> | undefined;
  #abandoned = false;

  constructor(
    private readonly settings: ConnectionSettings,
    private readonly onError: ErrorHandler,
  ) {
    this.#free = settings.poolSize;
    this.#waiting = new WaitingRoom(settings.room);
  }

  /** Lends a connection and takes it back clean: after a failure it is rolled back, or dropped if that fails too. */
  async lend<T>(tenantId: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    await this.#slot(tenantId);
    try {
      return await this.#withClient(work);
    } catch (error) {
      throw translate(error);
    } finally {
      // A waiter takes over the place directly, so nobody overtakes it.
      const next = this.#waiting.next();
      if (next) this.#settle(next, () => next.resolve());
      else this.#free += 1;
    }
  }

  /** `force`: breaks the connections that are lent out, so that their work fails now. */
  async close(force: boolean): Promise<void> {
    if (force) {
      this.#abandoned = true;
      for (const waiter of this.#waiting.clear()) this.#settle(waiter, () => waiter.reject(closed()));
      for (const client of this.#lent) void (client as unknown as pg.Client).end().catch(() => undefined);
    }
    const pool = await this.#pool?.catch(() => undefined);
    await pool?.end();
  }

  async #slot(tenantId: string): Promise<void> {
    if (this.#abandoned) throw closed();
    if (this.#free > 0) {
      this.#free -= 1;
      return;
    }
    const { statementTimeoutMs } = this.settings;
    await new Promise<void>((resolve, reject) => {
      const late = (): void => reject(new PlatformError(ErrorCodes.UNAVAILABLE, `no database connection became free within ${statementTimeoutMs} ms`));
      const waiter: Waiter = { tenantId, resolve, reject, timer: setTimeout(() => this.#settle(waiter, late), statementTimeoutMs) };
      try {
        this.#waiting.add(tenantId, waiter);
      } catch (error) {
        clearTimeout(waiter.timer);
        throw error;
      }
    });
  }

  /** Takes a waiter out of the queue in the same step, so that a place is never given to one that is gone. */
  #settle(waiter: Waiter, how: () => void): void {
    clearTimeout(waiter.timer);
    this.#waiting.delete(waiter.tenantId, waiter);
    how();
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
      if (isUnanswered(error)) broken = error as Error;
      else await client.query('ROLLBACK').catch((failure: Error) => (broken = failure));
      throw error;
    } finally {
      this.#lent.delete(client);
      client.off('error', onError);
      client.release(broken ?? this.#abandoned);
    }
  }

  async #openPool(): Promise<pg.Pool> {
    const driver = await loadDriver();
    const pool = new driver.Pool({ ...connectionConfig(driver, this.settings.url, 'ameen-store', this.settings.statementTimeoutMs + ANSWER_MARGIN_MS), max: this.settings.poolSize });
    // A connection that breaks while idle leaves the pool by itself; the next call opens another.
    pool.on('error', (error) => this.onError(translate(error)));
    return pool;
  }
}
