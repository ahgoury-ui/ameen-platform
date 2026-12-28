/**
 * Records on their way to a collector. Adding one takes no time and never fails: the box holds so
 * many, and what comes when it is full is lost and counted. One request is under way at a time; a
 * collector that is away is asked again later, less and less often, and a batch that it did not
 * take after several tries is lost and counted.
 */
import { bindTenantContext } from '@ameen/kernel';

/** `again`: worth another try, after so long if the collector said so. */
export type Sent = { readonly how: 'sent'; readonly refused: number } | { readonly how: 'again' | 'lost'; readonly reason: string; readonly afterMs?: number };
export type Loss = 'queue_full' | 'unsent' | 'refused';

export interface OutboxOptions<T> {
  readonly send: (batch: readonly T[], signal: AbortSignal) => Promise<Sent>;
  /** So many of these records are lost: all of them, or as many as the collector refused, which does not say which. */
  readonly onLoss: (loss: Loss, count: number, among: readonly T[]) => void;
  /** Told how each request ended. */
  readonly onState: (reason: string | undefined) => void;
  /** Records it holds, and of these the most in one request. */
  readonly capacity: number;
  readonly batch: number;
  readonly everyMs: number;
  readonly tries?: number;
  readonly backoffMs?: number;
  readonly random?: () => number;
}

const LONGEST_MS = 30_000;
/** A collector may ask for more time than our own pauses have, and gets this much at most. Nothing but the box waits meanwhile, and that stays as it is. */
const PATIENCE_MS = 300_000;
export const askedFor = (ms: number | undefined): number => Math.min(PATIENCE_MS, ms ?? 0);

export class Outbox<T> {
  readonly #options: Required<OutboxOptions<T>>;
  readonly #waiting: T[] = [];
  readonly #stop = new AbortController();
  /** Sending is nobody's turn: it runs outside the flow of whoever added a record. */
  readonly #outside: (fn: () => void) => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  /** Failures in a row, and of these the ones of the batch that is next. */
  #failures = 0;
  #tried = 0;
  #asked = 0;
  #open = false;
  #closing = false;

  constructor(options: OutboxOptions<T>) {
    this.#options = { tries: 5, backoffMs: 1000, random: Math.random, ...options };
    this.#outside = bindTenantContext((fn: () => void) => fn());
  }

  /** From now on records are sent. Until then they are kept. */
  open(): void {
    this.#open = true;
    this.#arm(this.#options.everyMs);
  }

  add(record: T): void {
    if (this.#closing) return this.#options.onLoss('unsent', 1, [record]);
    if (this.#waiting.length >= this.#options.capacity) return this.#options.onLoss('queue_full', 1, [record]);
    this.#waiting.push(record);
    if (this.#open && this.#failures === 0 && this.#waiting.length === this.#options.batch) this.#arm(0);
  }

  get waiting(): number {
    return this.#waiting.length;
  }

  #arm(ms: number): void {
    if (this.#closing) return;
    clearTimeout(this.#timer);
    this.#outside(() => {
      this.#timer = setTimeout(() => void this.#round(), ms);
      this.#timer.unref();
    });
  }

  /** Sends until the box is empty or the collector does not take more. */
  #round(): Promise<void> {
    this.#running ??= this.#drain().finally(() => {
      this.#running = undefined;
      const { everyMs, backoffMs, random } = this.#options;
      const pause = Math.min(LONGEST_MS, backoffMs * 2 ** (this.#failures - 1));
      this.#arm(this.#failures === 0 ? everyMs : Math.max(this.#asked, pause / 2 + (pause / 2) * random()));
    });
    return this.#running;
  }

  async #drain(): Promise<void> {
    while (this.#waiting.length > 0 && !this.#stop.signal.aborted) if (!(await this.#one())) return;
  }

  async #one(): Promise<boolean> {
    const { send, onLoss, onState, batch, tries } = this.#options;
    const records = this.#waiting.slice(0, batch);
    const sent = await send(records, this.#stop.signal).catch((): Sent => ({ how: 'lost', reason: 'internal' }));
    this.#asked = 0;
    // What became of a request that was given up at the end is told by whoever closes.
    const tell = this.#stop.signal.aborted ? () => undefined : onState;
    if (sent.how === 'sent') {
      this.#waiting.splice(0, records.length);
      this.#failures = this.#tried = 0;
      if (sent.refused > 0) onLoss('refused', Math.min(sent.refused, records.length), records);
      tell(sent.refused > 0 ? 'refused_in_part' : undefined);
      return true;
    }
    this.#failures += 1;
    this.#tried += 1;
    tell(sent.reason);
    if (this.#stop.signal.aborted) return false;
    if (sent.how === 'again' && this.#tried < tries) {
      this.#asked = askedFor(sent.afterMs);
      return false;
    }
    this.#waiting.splice(0, records.length);
    onLoss(sent.how === 'lost' ? 'refused' : 'unsent', records.length, records);
    this.#asked = askedFor(sent.how === 'again' ? sent.afterMs : undefined);
    this.#tried = 0;
    return false;
  }

  /** Sends what there is, for so long at most. Used while the process goes on. */
  async flush(withinMs: number): Promise<void> {
    if (!this.#open) return;
    const until = performance.now() + withinMs;
    if (this.#running) await within(this.#running, withinMs);
    if (!this.#running) await within(this.#round(), until - performance.now());
  }

  /** Sends what there is, for so long at most, and then no more. What is left is lost. Gives how much. */
  async close(withinMs: number): Promise<number> {
    const until = performance.now() + withinMs;
    await this.flush(withinMs);
    this.#closing = true;
    clearTimeout(this.#timer);
    if (this.#open && this.#failures === 0 && this.#waiting.length > 0 && performance.now() < until) await within(this.#round(), until - performance.now());
    this.#stop.abort();
    const left = this.#waiting.splice(0);
    if (left.length > 0) this.#options.onLoss('unsent', left.length, left);
    return left.length;
  }
}

export async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, ms))))]);
  clearTimeout(timer);
}
