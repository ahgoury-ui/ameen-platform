/**
 * How much one question may cost. Anybody may ask one, so its cost is counted and not hoped for:
 * each place where a word stands counts once for every part of the question that asks for it.
 * The index of a tenant at its quota has about as many places as its text has words, and a
 * question has a limited number of parts, so a question a person asks stays far below the limit.
 * One that does not finds nothing by its words. Putting the places together takes about twice as
 * many steps again. Other work runs in between all of them. Decision 0078.
 */
import { Pace } from '../common.js';

export const MOST_WORK = 3_000_000;

export class Work {
  done = 0;
  /** Everything that was gone through: those places, and what they add up to. */
  steps = 0;

  constructor(private readonly pace: Pace = new Pace(), private readonly most = MOST_WORK) {}

  /** Whether so many more places may be looked at. */
  may(places: number): boolean {
    if (this.done + places > this.most) return false;
    this.done += places;
    return true;
  }

  /** Counts so many steps. Whether it is time to give way. */
  due(steps: number): boolean {
    this.steps += steps;
    return this.pace.due(steps);
  }

  async rest(): Promise<void> {
    await this.pace.rest();
  }
}
