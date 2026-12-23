
/** Something was appended to a stream. `stream` is in encoded form. */
export interface Change {
  readonly tenantId: string;
  readonly stream: string;
  readonly sequence: number;
}

/** Where changes made by other nodes are found. */
export interface ChangeSource {
  /** The streams appended to at or after `since`, or in the last `OVERLAP_MS` when it is absent, and the source's time. */
  poll(since: number | undefined): Promise<{ readonly now: number; readonly changes: readonly Change[] }>;
  /** How long to wait before the next poll. Asked again each time, so it can depend on the listener's state. */
  interval(): number;
}

export type ErrorHandler = (error: unknown) => void;

/** A row becomes visible when its transaction commits, after the time written in it. Polls look back this far. */
export const OVERLAP_MS = 60_000;

/**
 * Tells consumers in this process that a stream has grown, whatever node grew it. Changes arrive by
 * `publish` (this process, or a database notification) and by polling; both paths may report the
 * same change, and the highest sequence seen per stream keeps it from being passed on twice.
 * Consumers get a hint, not a log: several appends may arrive as one change with the last sequence.
 */
export class ChangeFeed {
  readonly #source: ChangeSource | undefined;
  readonly #onError: ErrorHandler;
  readonly #consumers = new Set<(change: Change) => void>();
  readonly #seen = new Map<string, { sequence: number; at: number }>();
  #now: number | undefined;
  #polls: Promise<void> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(source: ChangeSource | undefined, onError: ErrorHandler) {
    this.#source = source;
    this.#onError = onError;
  }

  publish(change: Change): void {
    if (this.#consumers.size === 0) return;
    const id = JSON.stringify([change.tenantId, change.stream]);
    const seen = this.#seen.get(id);
    if (seen && seen.sequence >= change.sequence) {
      seen.at = this.#now ?? 0;
      return;
    }
    this.#seen.set(id, { sequence: change.sequence, at: this.#now ?? 0 });
    for (const consumer of this.#consumers) consumer(change);
  }

  /** Adds a consumer for changes made from now on. Rejects when the source cannot be read. */
  async join(consumer: (change: Change) => void): Promise<() => void> {
    // What happened before now must be marked as seen first, or the new consumer would be told of it.
    await this.#poll();
    this.#consumers.add(consumer);
    this.#schedule();
    return () => {
      this.#consumers.delete(consumer);
      if (this.#consumers.size > 0) return;
      clearTimeout(this.#timer);
      this.#timer = undefined;
    };
  }

  /** Polls at once: after a listener was lost or came back, changes may have been missed. */
  wake(): void {
    if (this.#consumers.size === 0 || this.#closed) return;
    this.#poll().catch((error: unknown) => this.#onError(error));
    this.#schedule();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#consumers.clear();
    clearTimeout(this.#timer);
    await this.#polls;
  }

  #schedule(): void {
    if (!this.#source || this.#closed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.wake(), this.#source.interval());
    this.#timer.unref();
  }

  #poll(): Promise<void> {
    const result = this.#polls.then(() => this.#pollOnce());
    this.#polls = result.catch(() => undefined);
    return result;
  }

  async #pollOnce(): Promise<void> {
    if (!this.#source || this.#closed) return;
    const { now, changes } = await this.#source.poll(this.#now === undefined ? undefined : this.#now - OVERLAP_MS);
    this.#now = now;
    for (const change of changes) {
      const id = JSON.stringify([change.tenantId, change.stream]);
      if (this.#consumers.size > 0) this.publish(change);
      else this.#seen.set(id, { sequence: change.sequence, at: now });
    }
    // An entry this old is outside what the next poll returns, so it can no longer prevent a repeat.
    for (const [id, { at }] of this.#seen) if (at < now - 2 * OVERLAP_MS) this.#seen.delete(id);
  }
}

/** Delivers the events of one stream in order, each once, by reading on from the last one delivered. */
export class StreamPump<E extends { readonly sequence: number }> {
  static readonly BATCH = 200;
  #cursor: number;
  #running: Promise<void> | undefined;
  #again = false;
  #stopped = false;
  #retry: NodeJS.Timeout | undefined;

  constructor(
    start: number,
    private readonly read: (after: number, limit: number) => Promise<readonly E[]>,
    private readonly deliver: (event: E) => void,
    private readonly onError: ErrorHandler,
  ) {
    this.#cursor = start;
  }

  /** There may be something new. Cheap and safe to call when there is not. */
  signal(): void {
    if (this.#stopped) return;
    this.#again = true;
    this.#running ??= this.#run().finally(() => {
      this.#running = undefined;
      if (this.#again) this.signal();
    });
  }

  /** After this resolves, nothing more is delivered. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#retry);
    await this.#running;
  }

  async #run(): Promise<void> {
    while (this.#again && !this.#stopped) {
      this.#again = false;
      try {
        const events = await this.read(this.#cursor, StreamPump.BATCH);
        for (const event of events) this.#deliverOne(event);
        if (events.length === StreamPump.BATCH) this.#again = true;
      } catch (error) {
        this.onError(error);
        this.#retry = setTimeout(() => this.signal(), 1000);
        this.#retry.unref();
        return;
      }
    }
  }

  #deliverOne(event: E): void {
    if (this.#stopped) return;
    this.#cursor = event.sequence;
    try {
      this.deliver(event);
    } catch (error) {
      this.onError(error);
    }
  }
}
