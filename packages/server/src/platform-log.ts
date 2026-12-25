/**
 * Where the platform keeps what belongs to no tenant: its own ledger and its own switch. The store
 * keeps everything by tenant, so the platform has a reserved id there. No tenant can have that id:
 * it is refused where tenants are resolved and where they are made, and the scope for it is made
 * here only, for a caller that holds the platform scope outside every tenant's flow.
 */
import { assertPlatformScope, tenantScope, type PlatformScope, type StoragePort, type TenantScope } from '@ameen/kernel';
import { STATE_NAMESPACE, tenantTurnClaim, type PlatformEventLog } from '@ameen/trust';

export const RESERVED_TENANT = 'ameen-platform';

export function reservedScope(scope: PlatformScope): TenantScope {
  assertPlatformScope(scope);
  return tenantScope(RESERVED_TENANT);
}

export function createPlatformLog(storage: Pick<StoragePort, 'events' | 'kv'>): PlatformEventLog {
  const { events } = storage;
  return Object.freeze({
    append: async (scope, stream, items, options) => events.append(reservedScope(scope), stream, items, options),
    read: async (scope, stream, options) => events.read(reservedScope(scope), stream, options),
    bounds: async (scope, stream) => events.bounds(reservedScope(scope), stream),
    trim: async (scope, stream, before) => events.trim(reservedScope(scope), stream, before),
    turn: (scope: PlatformScope) => tenantTurnClaim(storage as StoragePort, reservedScope(scope), STATE_NAMESPACE),
  } satisfies PlatformEventLog);
}
