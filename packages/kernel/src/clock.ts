import type { IsoTimestamp } from './contracts/common.js';

/** The source of time. Code takes a `Clock` instead of reading the system time, so tests control it. */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
}

export const systemClock: Clock = Object.freeze({ now: () => Date.now() });

/** A clock that moves only when told to. */
export interface ManualClock extends Clock {
  advance(ms: number): void;
  set(ms: number): void;
}

export function createManualClock(startMs = 0): ManualClock {
  let current = startMs;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    set: (ms) => {
      current = ms;
    },
  };
}

export function isoTimestamp(clock: Clock): IsoTimestamp {
  return new Date(clock.now()).toISOString();
}
