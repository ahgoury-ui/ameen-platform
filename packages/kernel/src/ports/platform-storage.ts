import type { Tenant } from '../contracts/tenant.js';
import type { PlatformScope, TenantId } from '../tenant/scope.js';
import type { JobLease, LeaseOptions, Page, PageOptions, WriteCondition } from './storage.js';

/**
 * A lease and the tenant it belongs to, with no job content. The worker enters that tenant's flow
 * and reads the job with `jobs.claimed(scope, lease)`.
 */
export interface TenantJobLease {
  readonly tenantId: TenantId;
  readonly lease: JobLease;
}

export interface MigrateOptions {
  /** Another release serves on this database, and nobody knows whether it is the one directly before. */
  readonly expandOnly?: boolean;
}

/** Tells that something changed, never what: the receiver reads the data through the tenant's scope. */
export interface ChangeNotice {
  readonly tenantId: TenantId;
  readonly stream: string;
  readonly sequence: number;
}

/**
 * The few storage operations that have no single tenant. Each takes a `PlatformScope`, which a
 * tenant flow cannot obtain. Nothing here returns tenant data: only the registry, an index from a
 * lookup key to a tenant id, job leases without payloads, and notices that carry no payload.
 */
export interface PlatformStoragePort {
  readonly tenants: TenantRegistry;
  readonly directory: TenantDirectory;
  /** Leases due jobs of any tenant from the named queues. */
  leaseJobs(scope: PlatformScope, queues: readonly string[], options: LeaseOptions): Promise<readonly TenantJobLease[]>;
  /** Calls `listener` when events are appended to a stream whose name starts with `streamPrefix`, in any tenant, on any node. */
  watch(scope: PlatformScope, streamPrefix: string, listener: (notice: ChangeNotice) => void): Promise<() => Promise<void>>;
  /** Applies pending schema migrations. Returns the versions applied. With `expandOnly` it refuses with `conflict`, and applies none, when one of them removes something. */
  migrate(scope: PlatformScope, options?: MigrateOptions): Promise<readonly string[]>;
  /** Resolves when the store can serve requests; rejects with `unavailable` otherwise. */
  ready(scope: PlatformScope): Promise<void>;
  close(scope: PlatformScope): Promise<void>;
}

export interface TenantRegistry {
  get(scope: PlatformScope, tenantId: TenantId): Promise<{ readonly tenant: Tenant; readonly version: number } | undefined>;
  /** Returns the new version. */
  put(scope: PlatformScope, tenant: Tenant, options?: WriteCondition): Promise<number>;
  list(scope: PlatformScope, options?: PageOptions): Promise<Page<Tenant>>;
  /**
   * Deletes everything the tenant holds, every directory key that leads to it, and its entry, in
   * that order: a call that failed is repeated. From its beginning until `put` makes a tenant under
   * the id again, whatever still writes for the tenant is refused with `not_found`, and a key of the
   * directory is not bound to it. It decides nothing: who may erase a tenant, and the record of it,
   * belong to the caller.
   */
  erase(scope: PlatformScope, tenantId: TenantId, options?: WriteCondition): Promise<void>;
}

/**
 * Finds the tenant for something that arrives before the tenant is known: the hash of an API key,
 * a host name, a token issuer. `kind` separates the key spaces; a key maps to at most one tenant.
 */
export interface TenantDirectory {
  resolve(scope: PlatformScope, kind: string, key: string): Promise<TenantId | undefined>;
  /** `conflict` when the key already belongs to another tenant. */
  bind(scope: PlatformScope, kind: string, key: string, tenantId: TenantId): Promise<void>;
  unbind(scope: PlatformScope, kind: string, key: string): Promise<boolean>;
}
