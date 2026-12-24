import type { ErrorHandler } from './front/lifecycle.js';
import { closed } from './front/checks.js';

/** Something was appended to a stream. `stream` is in encoded form. Always read from the store, never from a notification. */
export interface Change {
  readonly tenantId: string;
  readonly stream: string;
  readonly sequence: number;
}

export type StreamKey = readonly [tenantId: string, stream: string];

export interface Look {
  readonly cursor: string;
  /** Of the streams asked for, those that grew; all of them when no cursor was given. One key lookup each, whatever other tenants do. */
  readonly heads: readonly Change[];
  /** Streams of any tenant with one of the prefixes that grew; none when no cursor was given. */
  readonly grown: readonly Change[];
}

/** Where the feed reads the state of streams, including what other nodes appended. */
export interface ChangeSource {
  /** Called when the first consumer arrives. A source that can be notified starts to listen. */
  start(): void;
  /** Whether an append of this process comes back as a wake-up. If not, the feed wakes itself. */
  notifies(): boolean;
  /**
   * What changed after `cursor`, each change once, and the cursor to go on from. A change that
   * commits after others that were read already is still found by the look after its commit.
   */
  look(cursor: string | undefined, streams: readonly StreamKey[], prefixes: readonly string[]): Promise<Look>;
  /** How long to wait before looking again unasked; `undefined` for never. `degraded`: the last look failed. */
  interval(degraded: boolean): number | undefined;
}

/** Wake-ups that come faster than this share one look at the store, so a flood of them costs little. */
const WAKE_GAP_MS = 20;
/** Under load, the feed looks for at most one part in this many of the time. */
const REST = 4;

/** Leaves out what a shorter prefix covers, so that no stream is reported twice. */
export function withoutCovered(prefixes: Iterable<string>): string[] {
  const all = [...new Set(prefixes)];
  return all.filter((prefix) => !all.some((other) => other !== prefix && prefix.startsWith(other)));
}

interface Watcher {
  readonly prefix: string;
  readonly deliver: (change: Change) => void;
}

interface Joiner extends Watcher {
  resolve(): void;
  reject(error: unknown): void;
}

const idOf = (tenantId: string, stream: string): string => JSON.stringify([tenantId, stream]);

/**
 * Tells consumers in this process that streams have grown, whatever node grew them. A wake-up is
 * only a hint that it may be worth looking: the feed then reads the state from the store, and that
 * is the only thing it acts on. One look at a time serves every consumer of the node.
 */
export class ChangeFeed {
  readonly #source: ChangeSource;
  readonly #onError: ErrorHandler;
  readonly #pumps = new Map<string, { readonly key: StreamKey; readonly pumps: Set<Pump> }>();
  readonly #watchers = new Set<Watcher>();
  #joiners: Joiner[] = [];
  #cursor: string | undefined;
  #looking: Promise<void> | undefined;
  #again = false;
  #degraded = false;
  /** Not before this time, unless somebody waits for the result. */
  #restUntil = Number.NEGATIVE_INFINITY;
  #timer: NodeJS.Timeout | undefined;
  #due = Number.POSITIVE_INFINITY;
  #closed = false;

  constructor(source: ChangeSource, onError: ErrorHandler) {
    this.#source = source;
    this.#onError = (error) => {
      if (!this.#closed) onError(error);
    };
  }

  /** There may be something new. Cheap, never throws, and may be called by anyone at any rate. */
  wake(): void {
    if (this.#closed || (this.#pumps.size === 0 && this.#watchers.size === 0)) return;
    if (this.#looking) this.#again = true;
    else this.#lookIn(Math.max(0, this.#restUntil - performance.now()));
  }

  /** This process appended something. */
  appended(): void {
    if (!this.#source.notifies()) this.wake();
  }

  /** Delivers the events after `after`. Does not read anything but this stream. */
  subscribe<E extends Sequenced>(key: StreamKey, after: number, reader: StreamReader<E>, deliver: (event: E) => void): () => Promise<void> {
    if (this.#closed) throw closed();
    const pump = new StreamPump<E>(after, reader, deliver, this.#onError, () => {
      this.#degraded = true;
      this.#schedule();
    });
    const id = idOf(...key);
    const entry = this.#pumps.get(id) ?? { key, pumps: new Set<Pump>() };
    entry.pumps.add(pump);
    this.#pumps.set(id, entry);
    this.#source.start();
    this.#schedule();
    // An append after `after` was read and before this moment woke nobody.
    pump.signal();
    return async () => {
      entry.pumps.delete(pump);
      if (entry.pumps.size === 0 && this.#pumps.get(id) === entry) this.#pumps.delete(id);
      this.#restIfUnused();
      await pump.stop();
    };
  }

  /** Reports streams with this prefix that grow from now on. Rejects when the store cannot be read. */
  async watch(prefix: string, deliver: (change: Change) => void): Promise<() => void> {
    if (this.#closed) throw closed();
    this.#source.start();
    // The cursor must first move past what happened before now, or the new watcher would be told of it.
    // Watchers that arrive while a look is running share the next one.
    const watcher = await new Promise<Joiner>((resolve, reject) => {
      const joiner: Joiner = { prefix, deliver, resolve: () => resolve(joiner), reject };
      this.#joiners.push(joiner);
      if (this.#looking) this.#again = true;
      else this.#lookIn(0);
    });
    return () => {
      this.#watchers.delete(watcher);
      this.#restIfUnused();
    };
  }

  /** After this resolves nothing is delivered or reported, and no timer is left. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#rest();
    for (const joiner of this.#joiners.splice(0)) joiner.reject(closed());
    this.#watchers.clear();
    const pumps = [...this.#pumps.values()].flatMap((entry) => [...entry.pumps]);
    this.#pumps.clear();
    await Promise.all([this.#looking, ...pumps.map((pump) => pump.stop())]);
  }

  #restIfUnused(): void {
    if (this.#watchers.size === 0 && this.#joiners.length === 0 && this.#pumps.size === 0) this.#rest();
  }

  #schedule(): void {
    const wait = this.#source.interval(this.#degraded);
    if (wait !== undefined && !this.#looking) this.#lookIn(wait);
  }

  /** Never puts off a look that is already due sooner. */
  #lookIn(ms: number): void {
    // At once and without a timer: somebody waits for this look, and a timer here keeps no process alive.
    if (ms === 0) return this.#start();
    const due = performance.now() + ms;
    if (this.#closed || this.#due <= due) return;
    this.#rest();
    this.#due = due;
    this.#timer = setTimeout(() => this.#start(), ms);
    this.#timer.unref();
  }

  #rest(): void {
    clearTimeout(this.#timer);
    this.#due = Number.POSITIVE_INFINITY;
  }

  #start(): void {
    this.#rest();
    if (this.#looking || this.#closed) return;
    this.#again = false;
    const started = performance.now();
    this.#looking = this.#look()
      .then(() => (this.#degraded = [...this.#pumps.values()].some(({ pumps }) => [...pumps].some((pump) => pump.stalled))), (error: unknown) => {
        this.#degraded = true;
        this.#onError(error);
      })
      .then(() => {
        this.#looking = undefined;
        const ended = performance.now();
        this.#restUntil = Math.max(started + WAKE_GAP_MS, ended + (REST - 1) * (ended - started));
        if (this.#joiners.length > 0) this.#lookIn(0);
        else if (this.#again) this.wake();
        else if (this.#pumps.size > 0 || this.#watchers.size > 0) this.#schedule();
      });
  }

  async #look(): Promise<void> {
    const entries = [...this.#pumps.values()];
    const asked = new Set(entries.flatMap((entry) => [...entry.pumps]));
    const joiners = this.#joiners.splice(0);
    try {
      const { cursor, heads, grown } = await this.#source.look(this.#cursor, entries.map((entry) => entry.key), withoutCovered([...this.#watchers].map((watcher) => watcher.prefix)));
      if (this.#closed) throw closed();
      this.#cursor = cursor;
      for (const { tenantId, stream, sequence } of heads) for (const pump of this.#pumps.get(idOf(tenantId, stream))?.pumps ?? []) pump.offer(sequence);
      for (const change of grown) this.#announce(change);
    } catch (error) {
      for (const joiner of joiners) joiner.reject(error);
      throw error;
    }
    // The cursor may have passed an append that came after a new subscriber's first read, in a
    // stream this look did not ask for. And what a subscriber failed to read is not reported again.
    for (const { pumps } of this.#pumps.values()) for (const pump of pumps) if (pump.stalled || !asked.has(pump)) pump.signal();
    for (const joiner of joiners) {
      this.#watchers.add(joiner);
      joiner.resolve();
    }
  }

  #announce(change: Change): void {
    for (const { prefix, deliver } of this.#watchers) {
      if (!change.stream.startsWith(prefix)) continue;
      try {
        deliver(change);
      } catch (error) {
        this.#onError(error);
      }
    }
  }
}

interface Sequenced {
  readonly sequence: number;
}
type StreamReader<E> = (after: number, limit: number) => Promise<readonly E[]>;
type Pump = Pick<StreamPump<Sequenced>, 'offer' | 'signal' | 'stop' | 'stalled'>;

/** Delivers the events of one stream in order, each once, by reading on from the last one delivered. */
export class StreamPump<E extends Sequenced> {
  static readonly BATCH = 200;
  #cursor: number;
  #head = 0;
  #running: Promise<void> | undefined;
  #again = false;
  #stopped = false;
  #stalled = false;

  constructor(
    start: number,
    private readonly read: StreamReader<E>,
    private readonly deliver: (event: E) => void,
    private readonly onError: ErrorHandler,
    /** A read failed. `stalled` says so until the next `signal` reads again. */
    private readonly onFailure: () => void,
  ) {
    this.#cursor = start;
  }

  get stalled(): boolean {
    return this.#stalled;
  }

  /** The store says the stream ends at `head`. */
  offer(head: number): void {
    if (head <= this.#cursor) return;
    this.#head = head;
    this.signal();
  }

  /** Reads on, whether or not there is anything new. */
  signal(): void {
    if (this.#stopped) return;
    this.#stalled = false;
    this.#again = true;
    this.#running ??= this.#run().then(() => {
      this.#running = undefined;
      if (this.#again) this.signal();
    });
  }

  /** After this resolves, nothing more is delivered. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#running;
  }

  async #run(): Promise<void> {
    while (this.#again && !this.#stopped) {
      this.#again = false;
      const head = this.#head;
      try {
        const events = await this.read(this.#cursor, StreamPump.BATCH);
        for (const event of events) this.#deliverOne(event);
        if (events.length === StreamPump.BATCH) this.#again = true;
        // The head was read before the events: if it is still ahead, the events in between were trimmed.
        else this.#cursor = Math.max(this.#cursor, head);
      } catch (error) {
        this.#again = false;
        if (this.#stopped) return;
        this.#stalled = true;
        this.onError(error);
        this.onFailure();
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
