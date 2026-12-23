import { ErrorCodes, PlatformError } from '../errors.js';

declare const tenantIdBrand: unique symbol;

/** A validated tenant identifier. Obtain one with `parseTenantId`. */
export type TenantId = string & { readonly [tenantIdBrand]: true };

/** Lowercase letters, digits and hyphens; safe inside storage keys, paths, host names and log lines. */
const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function isTenantId(value: unknown): value is TenantId {
  return typeof value === 'string' && TENANT_ID_PATTERN.test(value);
}

export function parseTenantId(value: string): TenantId {
  if (!isTenantId(value)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'tenant id must be 1 to 63 lowercase letters, digits or hyphens');
  }
  return value;
}

const MINT = Symbol('mint');

function guard(token: symbol): void {
  if (token !== MINT) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a scope cannot be constructed directly');
}

let mintTenant: (tenantId: TenantId) => TenantScope;
let mintPlatform: () => PlatformScope;

/**
 * Proof that a call is made for one tenant. Every tenant-data port method takes one first.
 * It cannot be constructed, spread, cloned or revived from JSON: the only sources are
 * `tenantScope()` and the tenant context. Adapters read the id with `tenantIdOf()`, which
 * rejects anything that is not a real scope.
 */
export class TenantScope {
  readonly #tenantId: TenantId;

  private constructor(token: symbol, tenantId: TenantId) {
    guard(token);
    this.#tenantId = tenantId;
    Object.freeze(this);
  }

  static {
    mintTenant = (tenantId) => new TenantScope(MINT, tenantId);
  }

  get tenantId(): TenantId {
    return this.#tenantId;
  }

  static is(value: unknown): value is TenantScope {
    return typeof value === 'object' && value !== null && #tenantId in value;
  }

  toJSON(): { kind: 'tenant-scope' } {
    return { kind: 'tenant-scope' };
  }
}

/**
 * Proof that a call is a platform operation that has no single tenant: the tenant registry,
 * resolving a credential to a tenant, leasing jobs for any tenant, migrations. It opens only the
 * narrow `PlatformStoragePort` and cannot be obtained inside a tenant flow.
 */
export class PlatformScope {
  readonly #platform = true;

  private constructor(token: symbol) {
    guard(token);
    Object.freeze(this);
  }

  static {
    mintPlatform = () => new PlatformScope(MINT);
  }

  static is(value: unknown): value is PlatformScope {
    return typeof value === 'object' && value !== null && #platform in value;
  }

  toJSON(): { kind: 'platform-scope' } {
    return { kind: 'platform-scope' };
  }
}

/** Kernel-internal: not exported from the package. */
export function mintTenantScope(tenantId: TenantId): TenantScope {
  return mintTenant(tenantId);
}

/** Kernel-internal: not exported from the package. */
export function mintPlatformScope(): PlatformScope {
  return mintPlatform();
}

/** The tenant of a scope. Adapters call this, never `scope.tenantId`, so a forged object is refused. */
export function tenantIdOf(scope: TenantScope): TenantId {
  if (!TenantScope.is(scope)) {
    throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'storage was called without a real tenant scope');
  }
  return scope.tenantId;
}

/** Adapters call this at the top of every platform-level method. */
export function assertPlatformScope(scope: PlatformScope): void {
  if (!PlatformScope.is(scope)) {
    throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a platform operation was called without a real platform scope');
  }
}
