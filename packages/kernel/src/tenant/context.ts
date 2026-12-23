import { AsyncLocalStorage } from 'node:async_hooks';
import type { Tenant } from '../contracts/tenant.js';
import { ErrorCodes, PlatformError } from '../errors.js';
import { deepFreeze } from '../freeze.js';
import { PlatformScope, TenantScope, mintPlatformScope, mintTenantScope, parseTenantId, type TenantId } from './scope.js';

/** What a flow knows about the tenant it runs for. */
export interface TenantContext {
  /** A deep, frozen copy taken when the flow started: later changes to the original do not reach the flow. */
  readonly tenant: Tenant;
  readonly scope: TenantScope;
}

const storage = new AsyncLocalStorage<TenantContext>();

/**
 * Runs `fn` for one tenant. Everything `fn` calls and awaits sees that tenant; nothing outside does.
 * Nesting for the same tenant is allowed and keeps the outer snapshot. Nesting for a different
 * tenant is refused: a flow belongs to one tenant from start to end.
 *
 * One thing does not follow the flow by itself: an async iterator runs in the context of whoever
 * calls `next()`, not of whoever created it. Anything that hands out an `AsyncIterable` or keeps a
 * callback for later must bind it with `bindTenantIterable` or `bindTenantContext`.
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
    tenant: deepFreeze({ ...structuredClone(tenant), id: tenantId }),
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

function violation(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, detail);
}

/**
 * The tenant of a scope. Adapters call this, never `scope.tenantId`. It refuses anything that is
 * not a real scope, and, inside a tenant flow, a scope of any other tenant: a scope obtained
 * earlier or elsewhere cannot be used to reach across from a running flow.
 */
export function tenantIdOf(scope: TenantScope): TenantId {
  if (!TenantScope.is(scope)) throw violation('storage was called without a real tenant scope');
  const flow = storage.getStore();
  if (flow && flow.tenant.id !== scope.tenantId) throw violation('a flow for one tenant used the scope of another tenant');
  return scope.tenantId;
}

/**
 * Adapters call this at the top of every platform-level method. It refuses anything that is not a
 * real platform scope, and any use inside a tenant flow, even of a scope obtained before the flow began.
 */
export function assertPlatformScope(scope: PlatformScope): void {
  if (!PlatformScope.is(scope)) throw violation('a platform operation was called without a real platform scope');
  if (storage.getStore()) throw violation('a tenant flow used the platform scope');
}

type Enter = <R>(fn: () => R) => R;

/** The tenant context of this moment, as a function that runs code in it: a tenant's flow, or none. */
function capture(): Enter {
  const context = storage.getStore();
  return context ? (fn) => storage.run(context, fn) : (fn) => storage.exit(fn);
}

/**
 * Ties a callback to the tenant context in force now. Whenever and wherever it is later called, it
 * runs for this tenant, or for no tenant if there is none now. For listeners, timers and anything
 * else kept for later.
 */
export function bindTenantContext<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const enter = capture();
  return (...args) => enter(() => fn(...args));
}

/**
 * Ties an async iterable to the tenant context in force now, so that its body sees this tenant on
 * every step whoever consumes it. Every port method that returns an `AsyncIterable` returns a bound one.
 */
export function bindTenantIterable<T>(iterable: AsyncIterable<T>): AsyncIterable<T> {
  const enter = capture();
  return {
    [Symbol.asyncIterator](): AsyncIterator<T> {
      const iterator = enter(() => iterable[Symbol.asyncIterator]());
      const bound: AsyncIterator<T> = { next: (...args) => enter(() => iterator.next(...args)) };
      if (iterator.return) bound.return = (value) => enter(() => (iterator.return as NonNullable<typeof iterator.return>)(value));
      if (iterator.throw) bound.throw = (error) => enter(() => (iterator.throw as NonNullable<typeof iterator.throw>)(error));
      return bound;
    },
  };
}
