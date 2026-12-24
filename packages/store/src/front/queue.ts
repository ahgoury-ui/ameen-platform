import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { closed } from './checks.js';

/** Default for `maxWaitingCalls`: some seconds of work, and some tens of megabytes. */
export const MAX_WAITING_CALLS = 5_000;

export function overloaded(limit: number): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, `${limit} calls are already waiting for the store`);
}

/**
 * Promises that settle without any I/O are handled one after another before timers and sockets get
 * a chance. So work that needs no I/O has to give way by itself once it has had this long.
 */
const SLICE_MS = 5;
let turnStarted: number | undefined;

function turnIsOver(): boolean {
  const now = performance.now();
  if (turnStarted === undefined) {
    turnStarted = now;
    setImmediate(() => (turnStarted = undefined)).unref();
  }
  return now - turnStarted > SLICE_MS;
}

interface Call {
  start(): Promise<void>;
  reject(error: PlatformError): void;
}

/** Runs one piece of work at a time, in the order given, and lets the rest of the process run in between. */
export class SerialQueue {
  readonly #waiting = new Set<Call>();
  #draining: Promise<void> | undefined;
  #running = false;
  #abandoned = false;

  constructor(private readonly maxWaiting: number) {}

  /** One call is served and `maxWaiting` wait; more are refused at once. */
  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#abandoned) return Promise.reject(closed());
    // Before the first of them has started, the one to be served is still among those waiting.
    if (this.#waiting.size >= this.maxWaiting + (this.#running ? 0 : 1)) return Promise.reject(overloaded(this.maxWaiting));
    return new Promise<T>((resolve, reject) => {
      this.#waiting.add({ start: () => (async () => work())().then(resolve, reject), reject });
      if (!this.#draining) this.#start();
    });
  }

  /** Ends when the work in progress has. `force`: what has not started is refused; otherwise it is done first. */
  async close(force: boolean): Promise<void> {
    this.#abandoned ||= force;
    if (force) for (const call of this.#waiting) call.reject(closed());
    if (force) this.#waiting.clear();
    while (this.#draining) await this.#draining;
    this.#abandoned = true;
  }

  #start(): void {
    this.#draining = this.#drain().then(() => {
      this.#draining = undefined;
      // Added after the last look at the queue.
      if (this.#waiting.size > 0) this.#start();
    });
  }

  async #drain(): Promise<void> {
    while (this.#waiting.size > 0) {
      if (turnIsOver()) {
        await new Promise((resolve) => setImmediate(resolve));
        // The queue may have been closed meanwhile.
        continue;
      }
      const [call] = this.#waiting;
      if (!call) return;
      this.#waiting.delete(call);
      this.#running = true;
      await call.start();
      this.#running = false;
    }
  }
}
