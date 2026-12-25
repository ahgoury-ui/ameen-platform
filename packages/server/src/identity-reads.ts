/**
 * Reads of a tenant's keys, issuers, hosts and role assignments for a caller. The identity module
 * leaves these reads unchecked for its own use; whatever is offered to a person goes through here,
 * where the caller must hold the permission. A refusal is recorded by `authorize`.
 */
import type { AccessSettings, ApiKeyInfo, Identity, IssuerConfig, RoleAssignment } from '@ameen/identity';
import type { Principal, TenantScope } from '@ameen/kernel';

export interface IdentityReads {
  /** Needs `keys.read`. */
  apiKeys(scope: TenantScope, by: Principal, page?: Parameters<Identity['apiKeys']['list']>[1]): ReturnType<Identity['apiKeys']['list']>;
  /** Needs `keys.read`. */
  apiKey(scope: TenantScope, id: string, by: Principal): Promise<ApiKeyInfo | undefined>;
  /** Needs `identity.read`. */
  issuers(scope: TenantScope, by: Principal): Promise<readonly IssuerConfig[]>;
  /** Needs `identity.read`. */
  hosts(scope: TenantScope, by: Principal): Promise<readonly string[]>;
  /** Needs `roles.read`. */
  roleAssignment(scope: TenantScope, subject: RoleAssignment['subject'], by: Principal): Promise<RoleAssignment | undefined>;
  /** Needs `tenant.read`. */
  access(scope: TenantScope, by: Principal): Promise<AccessSettings>;
}

export function createIdentityReads(identity: Identity): IdentityReads {
  const allowed = async <T>(scope: TenantScope, by: Principal, permission: string, read: () => Promise<T>): Promise<T> => {
    await identity.authorize(scope, by, permission);
    return read();
  };
  return Object.freeze({
    apiKeys: (scope, by, page) => allowed(scope, by, 'keys.read', () => identity.apiKeys.list(scope, page)),
    apiKey: (scope, id, by) => allowed(scope, by, 'keys.read', () => identity.apiKeys.get(scope, id)),
    issuers: (scope, by) => allowed(scope, by, 'identity.read', () => identity.issuers.list(scope)),
    hosts: (scope, by) => allowed(scope, by, 'identity.read', () => identity.hosts.list(scope)),
    roleAssignment: (scope, subject, by) => allowed(scope, by, 'roles.read', () => identity.roles.assignment(scope, subject)),
    access: (scope, by) => allowed(scope, by, 'tenant.read', () => identity.access.get(scope)),
  } satisfies IdentityReads);
}
