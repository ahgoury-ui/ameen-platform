import { AsyncLocalStorage } from 'node:async_hooks';
import type { Tenant } from '../contracts/tenant.js';
import { ErrorCodes, PlatformError } from '../errors.js';
import {
  mintPlatformScope,
  mintTenantScope,
  parseTenantId,
  type PlatformScope,
  type TenantScope,
} from './scope.js';

/** What a flow knows about the tenant it runs for. */
export interface TenantContext {
  /** A frozen snapshot taken when the flow started. */
  readonly tenant: Tenant;
  readonly scope: TenantScope;
}

const storage = new AsyncLocalStorage<TenantContext>();

/**
 * Runs `fn` for one tenant. Everything it awaits sees the same tenant; nothing outside does.
 * Nesting for the same tenant is allowed and keeps the outer snapshot. Nesting for a different
 * tenant is refused: a flow belongs to one tenant from start to end.
 */
export function withTenant<T>(tenant: Tenant, fn: () => T): T {
  const tenantId = parseTenantId(tenant.id);
  const outer = storage.getStore();
  if (outer) {
    if (outer.tenant.id !== tenantId) {
      throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a flow for one tenant tried to enter another tenant');
    }
    return fn();
  }
  const context: TenantContext = Object.freeze({
    tenant: Object.freeze({ ...tenant, id: tenantId }),
    scope: mintTenantScope(tenantId),
  });
  return storage.run(context, fn);
}

/** The tenant context of the running flow. Throws `tenant_missing` when there is none. */
export function currentTenantContext(): TenantContext {
  const context = storage.getStore();
  if (!context) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'no tenant context: the call is not inside withTenant()');
  return context;
}

export function currentTenant(): Tenant {
  return currentTenantContext().tenant;
}

export function currentTenantScope(): TenantScope {
  return currentTenantContext().scope;
}

/** For telemetry tagging only: `undefined` outside a tenant flow. Never use it to decide access. */
export function tryCurrentTenantContext(): TenantContext | undefined {
  return storage.getStore();
}

/**
 * A scope for a known tenant id: for code that starts work for a tenant, such as a job worker or
 * tenant resolution. Inside a tenant flow it returns only that tenant's scope and refuses any other.
 */
export function tenantScope(tenantId: string): TenantScope {
  const id = parseTenantId(tenantId);
  const context = storage.getStore();
  if (!context) return mintTenantScope(id);
  if (context.tenant.id !== id) {
    throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a flow for one tenant asked for the scope of another tenant');
  }
  return context.scope;
}

/** The platform scope. Refused inside a tenant flow, so tenant-driven code can never widen its reach. */
export function platformScope(): PlatformScope {
  if (storage.getStore()) {
    throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a tenant flow asked for the platform scope');
  }
  return mintPlatformScope();
}
