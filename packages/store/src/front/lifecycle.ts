import { ErrorCodes, PlatformError, toPlatformError } from '@ameen/kernel';
import { closed } from './checks.js';

export type ErrorHandler = (error: unknown) => void;

/** Default time that `close` gives accepted calls: less than a server's default shutdown grace. */
export const DRAIN_TIMEOUT_MS = 20_000;

/** How long calls that are being broken off have to report their own outcome. */
const LAST_CALL_MS = 1_000;

/** What `close` shuts down, in this order. */
export interface Closable {
  /** Ends deliveries and timers. */
  quiet(): Promise<void>;
  /** Ends connections. `force`: calls are still running, and those that have not started must be refused now. */
  end(force: boolean): Promise<void>;
}

/** Counts the calls a store has accepted, so that closing lets them finish and accepts no more. */
export class Lifecycle {
  readonly #running = new Set<(error: PlatformError) => void>();
  readonly #onFirst: () => void;
  #idle: (() => void) | undefined;
  #closing: Promise<void> | undefined;
  #used = false;

  constructor(onFirst: () => void) {
    this.#onFirst = onFirst;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closing) return Promise.reject(closed());
    if (!this.#used) {
      this.#used = true;
      this.#onFirst();
    }
    return new Promise<T>((resolve, reject) => {
      this.#running.add(reject);
      void (async () => work())().then(resolve, reject).then(() => {
        this.#running.delete(reject);
        if (this.#running.size === 0) this.#idle?.();
      });
    });
  }

  /** The same object with every method, also of nested parts, counted. */
  guard<P extends object>(part: P): P {
    const entries = Object.entries(part).map(([name, member]: [string, unknown]) => {
      if (typeof member !== 'function') return [name, this.guard(member as object)];
      return [name, (...args: unknown[]) => this.run(() => (member as (...given: unknown[]) => Promise<unknown>)(...args))];
    });
    return Object.freeze(Object.fromEntries(entries)) as P;
  }

  close(parts: Closable, timeoutMs: number): Promise<void> {
    this.#closing ??= this.#close(parts, timeoutMs);
    return this.#closing;
  }

  async #close(parts: Closable, timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const drained = new Promise<void>((resolve) => {
      this.#idle = resolve;
      if (this.#running.size === 0) resolve();
    });
    const quiet = parts.quiet();
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(resolve, timeoutMs, 'late')));
    const outcome = await Promise.race([Promise.all([drained, quiet]), late]);
    clearTimeout(timer);
    const force = outcome === 'late';
    const ended = parts.end(force);
    if (force) {
      // Calls in progress may still finish or fail by themselves, and then say so truthfully.
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, LAST_CALL_MS).unref())]);
      for (const reject of this.#running) reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'the store closed before this call finished; whether it took effect is unknown'));
    }
    await ended;
    await quiet;
  }
}

/** Repeats a bounded piece of housekeeping. Its timer keeps no process alive, and `stop` ends it. */
export class Housekeeper {
  static readonly BATCH = 1000;
  static readonly BATCHES = 50;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<void> = Promise.resolve();
  #stopped = false;

  constructor(
    /** Removes up to `limit` items and returns how many it removed. */
    private readonly sweep: (limit: number) => Promise<number>,
    private readonly everyMs: number,
    private readonly onError: ErrorHandler,
  ) {}

  start(): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#running = this.#run().then(() => this.start());
    }, this.everyMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#running;
  }

  async #run(): Promise<void> {
    try {
      for (let batch = 0; batch < Housekeeper.BATCHES && !this.#stopped; batch += 1) {
        if ((await this.sweep(Housekeeper.BATCH)) < Housekeeper.BATCH) return;
      }
    } catch (error) {
      if (!this.#stopped) this.onError(toPlatformError(error));
    }
  }
}
