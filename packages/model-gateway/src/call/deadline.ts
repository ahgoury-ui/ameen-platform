/** The end of a whole call: when its time is over, or when whoever asked for it gives up. */
import { ErrorCodes } from '@ameen/kernel';
import { fail, type Wait } from '../common.js';

export class Deadline {
  readonly #expired = new AbortController();
  readonly #timer = new AbortController();
  readonly #callers: readonly AbortSignal[];
  /** Fires for either reason. */
  readonly signal: AbortSignal;

  constructor(wait: Wait, ms: number, callers: readonly AbortSignal[]) {
    this.#callers = callers;
    this.signal = AbortSignal.any([this.#expired.signal, ...callers]);
    void wait(ms, this.#timer.signal).then(() => {
      if (!this.#timer.signal.aborted) this.#expired.abort();
    });
  }

  /** The caller no longer wants the answer. That is a wish, not a refusal. */
  get abandoned(): boolean {
    return this.#callers.some((signal) => signal.aborted);
  }

  /** What to tell the caller about a failure: when the time was over, that is the reason, whatever broke because of it. */
  explain(error: unknown): unknown {
    if (this.abandoned) return fail(ErrorCodes.TIMEOUT, 'aborted');
    return this.#expired.signal.aborted ? fail(ErrorCodes.TIMEOUT, 'timeout') : error;
  }

  end(): void {
    this.#timer.abort();
  }
}
