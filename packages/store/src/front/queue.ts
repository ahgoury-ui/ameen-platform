import type { PlatformError } from '@ameen/kernel';
import { closed } from './checks.js';
import { WaitingRoom, type Room } from './waiting.js';

/**
 * Promises that settle without any I/O are handled one after another before timers and sockets get
 * a chance. So work that needs no I/O has to give way by itself once it has had this long.
 */
const SLICE_MS = 5;
let turnStarted: number | undefined;

/** When this turn began to do work. It ends when the event loop comes round to its immediates. */
function turn(now: number): number {
  if (turnStarted === undefined) {
    turnStarted = now;
    setImmediate(() => (turnStarted = undefined)).unref();
  }
  return turnStarted;
}

/**
 * To be awaited before a piece of synchronous work. When this process has not come round to its
 * timers and sockets for a while, it does so first. One immediate is not enough: it may run in the
 * same round of the event loop, before the timers that are due. A second one runs in the next round.
 * A single piece of work cannot be interrupted.
 */
export function giveWay(): Promise<void> | undefined {
  const now = performance.now();
  if (now - turn(now) <= SLICE_MS) return undefined;
  return new Promise((resolve) => setImmediate(() => setImmediate(() => {
    // What the caller does next counts from here, or a second long piece could follow it directly.
    turn(performance.now());
    resolve();
  })));
}

interface Call {
  start(): Promise<void>;
  reject(error: PlatformError): void;
}

/** Runs one piece of work at a time, tenant by tenant in turn, and lets the rest of the process run in between. */
export class SerialQueue {
  readonly #waiting: WaitingRoom<Call>;
  #draining: Promise<void> | undefined;
  #running = false;
  #abandoned = false;

  constructor(room: Room) {
    this.#waiting = new WaitingRoom(room);
  }

  /** One call is served while others wait; those that find no room are refused at once. */
  run<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    if (this.#abandoned) return Promise.reject(closed());
    return new Promise<T>((resolve, reject) => {
      // Before the first of them has started, the one to be served is still among those waiting.
      this.#waiting.add(tenantId, { start: () => (async () => work())().then(resolve, reject), reject }, this.#running ? 0 : 1);
      if (!this.#draining) this.#start();
    });
  }

  /** Ends when the work in progress has. `force`: what has not started is refused; otherwise it is done first. */
  async close(force: boolean): Promise<void> {
    this.#abandoned ||= force;
    if (force) for (const call of this.#waiting.clear()) call.reject(closed());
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
      const pause = giveWay();
      if (pause) {
        await pause;
        // The queue may have been closed meanwhile.
        continue;
      }
      const call = this.#waiting.next();
      if (!call) return;
      this.#running = true;
      await call.start();
      this.#running = false;
    }
  }
}
