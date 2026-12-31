/**
 * Whose turn it is to have an effect made on this node: few at a time, one of each tenant. Nobody
 * waits in here; who finds no place is sent away and asks again. For a while a place is then kept
 * for them, before anybody who came later or just had a turn. Decision 0121.
 */
import { ErrorCodes, PlatformError, tenantIdOf, type TenantScope } from '@ameen/kernel';

/** Trials at once on this node; one for each tenant. */
const MOST_AT_ONCE = 2;
/** How long a place is kept for who was sent away. */
export const WAITS_MS = 15_000;

export type Turnstile = <T>(scope: TenantScope, work: () => Promise<T>) => Promise<T>;

/** `now`: the time that passes for a computer, in milliseconds. */
export function turnstile(now: () => number = () => performance.now()): Turnstile {
  const inside = new Set<string>();
  /** By tenant, in the order in which they were first sent away: when they last asked. */
  const waiting = new Map<string, number>();
  const isFree = (tenant: string): boolean => {
    for (const [one, at] of waiting) if (now() - at > WAITS_MS) waiting.delete(one);
    const order = [...waiting.keys()];
    const before = waiting.has(tenant) ? order.indexOf(tenant) : order.length;
    return !inside.has(tenant) && inside.size + before < MOST_AT_ONCE;
  };
  return async (scope, work) => {
    const tenant = tenantIdOf(scope);
    if (!isFree(tenant)) {
      if (!inside.has(tenant)) waiting.set(tenant, now());
      throw new PlatformError(ErrorCodes.RATE_LIMITED, 'control plane: the effect of a change is being made already; try again in a moment');
    }
    waiting.delete(tenant);
    inside.add(tenant);
    try {
      return await work();
    } finally {
      inside.delete(tenant);
    }
  };
}
