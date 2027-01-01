/** Turns that were counted, for as long as a stopped server's turn can still be taken off again. */
import type { LedgerRecord } from '../format.js';
import { markOf, type Mark } from './count.js';

/** A session, and with it a turn that is not ended, lives for a day; twice that is on the safe side. */
const KEPT_MS = 2 * 86_400_000;
/** Between the clocks of two servers. */
export const CLOCKS_MS = 5 * 60_000;
const PRUNE_AT = 5000;

export class Marks {
  readonly #marks = new Map<string, Mark>();
  /** The first record that was looked at, and the time from which on all were. */
  #first: { readonly sequence: number; readonly at: number } | undefined;
  #pruneAt = PRUNE_AT;

  get all(): ReadonlyMap<string, Mark> {
    return this.#marks;
  }
  get first(): number | undefined {
    return this.#first?.sequence;
  }
  /** Whether a turn that began at a time would have been seen here. */
  reaches(since: string): boolean {
    return this.#first !== undefined && (this.#first.sequence === 1 || this.#first.at <= Date.parse(since) - CLOCKS_MS);
  }

  add(record: LedgerRecord): void {
    this.#first ??= { sequence: record.sequence, at: Date.parse(record.recordedAt) };
    const found = markOf(record);
    // Of a turn that is on record twice, the first is the one that was counted.
    if (found && !this.#marks.has(found.turnId)) this.#marks.set(found.turnId, found.mark);
    if (this.#marks.size >= this.#pruneAt) this.#prune(Date.parse(record.recordedAt) - KEPT_MS);
  }

  /** Records from before the first one here, oldest first and up to it. */
  before(records: readonly LedgerRecord[]): void {
    const [oldest] = records;
    if (!oldest) return;
    this.#first = { sequence: oldest.sequence, at: Date.parse(oldest.recordedAt) };
    // Going back to front, the first record of a turn is the one that stays.
    for (const record of [...records].reverse()) {
      const found = markOf(record);
      if (found) this.#marks.set(found.turnId, found.mark);
    }
  }

  #prune(before: number): void {
    for (const [turnId, { at }] of this.#marks) if (Date.parse(at) < before) this.#marks.delete(turnId);
    this.#pruneAt = Math.max(PRUNE_AT, 2 * this.#marks.size);
  }
}
