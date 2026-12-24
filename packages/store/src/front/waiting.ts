import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { invalid } from './checks.js';

/** How many calls may wait, and how many of them may be one tenant's. */
export interface Room {
  readonly calls: number;
  readonly perTenant: number;
}

/** Some seconds of work, and some tens of megabytes. */
const MAX_WAITING_CALLS = 5_000;
const TENANT_SHARE = 0.25;

export function roomOf({ maxWaitingCalls = MAX_WAITING_CALLS, tenantShare = TENANT_SHARE }: { readonly maxWaitingCalls?: number; readonly tenantShare?: number }): Room {
  if (!Number.isInteger(maxWaitingCalls) || maxWaitingCalls < 1) throw invalid('maxWaitingCalls must be a whole number from 1');
  if (!(tenantShare > 0 && tenantShare <= 1)) throw invalid('tenantShare must be more than 0 and at most 1');
  return { calls: maxWaitingCalls, perTenant: Math.max(1, Math.floor(maxWaitingCalls * tenantShare)) };
}

/** Whose turn it is when the store works for itself or for the platform. No tenant id is empty. */
export const PLATFORM = '';

/**
 * Calls that wait to be served. Tenants take turns, and each tenant's calls keep their order. So a
 * tenant that sends thousands of calls delays its own; another tenant waits for one of them at most.
 */
export class WaitingRoom<W> {
  /** The tenant whose turn is next comes first. */
  readonly #lines = new Map<string, Set<W>>();
  #size = 0;

  constructor(private readonly room: Room) {}

  /** Throws when there is no room. `extra`: places beyond the room that are free at this moment. */
  add(tenantId: string, waiter: W, extra = 0): void {
    const line = this.#lines.get(tenantId) ?? new Set<W>();
    if (this.#size >= this.room.calls + extra) throw new PlatformError(ErrorCodes.UNAVAILABLE, `${this.room.calls} calls are already waiting for the store`);
    if (line.size >= this.room.perTenant + extra) throw new PlatformError(ErrorCodes.UNAVAILABLE, `${this.room.perTenant} calls of this tenant are already waiting for the store`);
    line.add(waiter);
    this.#lines.set(tenantId, line);
    this.#size += 1;
  }

  get size(): number {
    return this.#size;
  }

  /** Takes out whoever is next. */
  next(): W | undefined {
    for (const [tenantId, line] of this.#lines) {
      for (const waiter of line) {
        this.delete(tenantId, waiter);
        // To the end: the others come first now.
        if (this.#lines.delete(tenantId)) this.#lines.set(tenantId, line);
        return waiter;
      }
    }
    return undefined;
  }

  delete(tenantId: string, waiter: W): void {
    const line = this.#lines.get(tenantId);
    if (!line?.delete(waiter)) return;
    this.#size -= 1;
    if (line.size === 0) this.#lines.delete(tenantId);
  }

  /** Empties the room and returns everybody who was in it. */
  clear(): W[] {
    const all = [...this.#lines.values()].flatMap((line) => [...line]);
    this.#lines.clear();
    this.#size = 0;
    return all;
  }
}
