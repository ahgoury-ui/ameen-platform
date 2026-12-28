/** Sends the figures from time to time. Each round has everything since the process began, so one that fails is made good by the next and is never sent again. */
import { bindTenantContext } from '@ameen/kernel';
import { within } from './outbox.js';

export class Rounds {
  readonly #send: (stop: AbortSignal) => Promise<void>;
  readonly #everyMs: number;
  readonly #stop = new AbortController();
  readonly #outside: (fn: () => void) => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  #open = false;

  constructor(everyMs: number, send: (stop: AbortSignal) => Promise<void>) {
    this.#everyMs = everyMs;
    this.#send = send;
    this.#outside = bindTenantContext((fn: () => void) => fn());
  }

  open(): void {
    this.#open = true;
    this.#arm();
  }

  #arm(): void {
    if (this.#stop.signal.aborted) return;
    clearTimeout(this.#timer);
    this.#outside(() => {
      this.#timer = setTimeout(() => void this.#round(), this.#everyMs);
      this.#timer.unref();
    });
  }

  #round(): Promise<void> {
    this.#running ??= this.#send(this.#stop.signal).catch(() => undefined).finally(() => {
      this.#running = undefined;
      this.#arm();
    });
    return this.#running;
  }

  async flush(withinMs: number): Promise<void> {
    if (!this.#open || this.#stop.signal.aborted) return;
    const until = performance.now() + withinMs;
    // One that is under way was read before now.
    if (this.#running) await within(this.#running, withinMs);
    if (!this.#running) await within(this.#round(), until - performance.now());
  }

  async close(withinMs: number): Promise<void> {
    await this.flush(withinMs);
    clearTimeout(this.#timer);
    this.#stop.abort();
  }
}
