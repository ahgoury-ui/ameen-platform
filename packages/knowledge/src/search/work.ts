/**
 * How much one question may cost. Anybody may ask one, so its cost is counted and not hoped for:
 * each place where a word stands counts once for every part of the question that asks for it.
 * The index of a tenant at its quota has about as many places as its text has words, and a
 * question has a limited number of parts, so a question a person asks stays far below the limit.
 * One that does not finds nothing by its words. Other work runs in between. Decision 0078.
 */
import { Pace } from '../common.js';

export const MOST_WORK = 3_000_000;

export class Work {
  done = 0;

  constructor(private readonly pace: Pace = new Pace(), private readonly most = MOST_WORK) {}

  /** Whether so many more places may be looked at. */
  async may(places: number): Promise<boolean> {
    if (this.done + places > this.most) return false;
    this.done += places;
    if (this.pace.due(places)) await this.pace.rest();
    return true;
  }
}
