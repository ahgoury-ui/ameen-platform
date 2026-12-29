import type { TenantId } from '@ameen/kernel';
import type { KeyRange } from '../front/checks.js';
import { compareText } from '../front/text.js';

/**
 * State kept apart per tenant. `of(tenantId)` is the only way to any row, which makes it this
 * adapter's tenant filter; tools/mutate-store-tenant-filters.mjs removes it at each use.
 */
export class Partitions<S> {
  readonly #states = new Map<string, S>();

  constructor(private readonly create: () => S) {}

  of(tenantId: TenantId): S {
    let state = this.#states.get(tenantId);
    if (!state) this.#states.set(tenantId, (state = this.create()));
    return state;
  }

  /** For the platform operations only. */
  entries(): IterableIterator<[string, S]> {
    return this.#states.entries();
  }

  /** Forgets a tenant that has no rows left. */
  drop(tenantId: string): void {
    this.#states.delete(tenantId);
  }
}

/** Rows by a compound key. */
export class Table<R> {
  readonly #rows = new Map<string, R>();
  static readonly id = (parts: readonly string[]): string => JSON.stringify(parts);

  get(...key: string[]): R | undefined {
    return this.#rows.get(Table.id(key));
  }
  set(key: readonly string[], row: R): void {
    this.#rows.set(Table.id(key), row);
  }
  delete(...key: string[]): boolean {
    return this.#rows.delete(Table.id(key));
  }
  clear(): void {
    this.#rows.clear();
  }
  get size(): number {
    return this.#rows.size;
  }
  /** Removes up to `limit` rows that match, and returns how many. */
  prune(matches: (row: R) => boolean, limit: number): number {
    let removed = 0;
    for (const [id, row] of this.#rows) {
      if (removed === limit) break;
      if (matches(row) && this.#rows.delete(id)) removed += 1;
    }
    return removed;
  }
  values(): R[] {
    return [...this.#rows.values()];
  }
}

/** What a tenant holds in one part of the store: for listing its names and for erasing it. */
export interface Held {
  /** With `beginning`: only the groups in which the text of something begins like that. */
  groups(tenantId: TenantId, beginning?: string): Iterable<string>;
  /** With `group`, where a part can do that: the rows of that group only. */
  clear(tenantId: TenantId, group?: string): void;
}

/** The rows of a range, in key order. */
export function selectRange<R>(rows: readonly R[], keyOf: (row: R) => string, range: KeyRange): R[] {
  const { from, until, after, fetch } = range;
  return rows
    .filter((row) => {
      const key = keyOf(row);
      return compareText(key, from) >= 0 && (until === undefined || compareText(key, until) < 0) && (after === undefined || compareText(key, after) > 0);
    })
    .sort((a, b) => compareText(keyOf(a), keyOf(b)))
    .slice(0, fetch);
}
