/**
 * How often a tenant may try a draft. A conversation in the sandbox makes a platform of its own for
 * each request and goes through all of it again, which costs up to about half a second of a
 * processor: as many of them as staff may send requests would keep the chat of every tenant
 * waiting. Counted for the tenant, over all of its staff and all nodes.
 */
import { ErrorCodes, PlatformError, type Clock, type StoragePort, type TenantScope } from '@ameen/kernel';

export const TRIALS_PER_MINUTE = 30;
const MINUTE = 60_000;

export function createTrialLimit({ storage, clock }: { readonly storage: Pick<StoragePort, 'kv'>; readonly clock: Clock }): (scope: TenantScope) => Promise<void> {
  return async (scope) => {
    const minute = Math.floor(clock.now() / MINUTE);
    const count = await storage.kv.increment(scope, 'connect.trials', String(minute), 1, { ttlMs: 2 * MINUTE });
    if (count > TRIALS_PER_MINUTE) throw new PlatformError(ErrorCodes.RATE_LIMITED, 'control plane: this tenant has tried drafts too often in this minute');
  };
}
