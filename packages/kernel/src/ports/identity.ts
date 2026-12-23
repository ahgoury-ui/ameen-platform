import type { DelegatedCredential, Principal } from '../contracts/identity.js';
import type { SecretValue } from '../secret-value.js';
import type { TenantId, TenantScope } from '../tenant/scope.js';

/** What a caller presents. A credential is a secret: it is never logged or stored. */
export type InboundCredential =
  | { readonly kind: 'api_key'; readonly key: SecretValue }
  | { readonly kind: 'bearer'; readonly token: SecretValue }
  | { readonly kind: 'none' };

/** What arrives with a request before the tenant is known. */
export interface TenantHint {
  readonly credential: InboundCredential;
  /** The request's host name, used only when there is no credential. */
  readonly host?: string;
}

/**
 * Who is calling, for which tenant, and what they may do.
 * An invalid credential is `unauthenticated` and stops there: it never falls through to another
 * way of finding a tenant.
 */
export interface IdentityPort {
  /** The tenant a request belongs to. `unauthenticated` for a bad credential, `tenant_missing` when nothing identifies one. */
  resolveTenant(hint: TenantHint): Promise<TenantId>;
  authenticate(scope: TenantScope, credential: InboundCredential): Promise<Principal>;
  /** Resolves when the principal holds the permission; rejects with `forbidden` otherwise. */
  authorize(scope: TenantScope, principal: Principal, permission: string): Promise<void>;
  /**
   * Exchanges the principal's `subjectToken` for a credential the named downstream system accepts.
   * `credential_missing` when the principal carries no token or the tenant has no exchange set up for the audience.
   */
  exchangeCustomerToken(scope: TenantScope, principal: Principal, audience: string): Promise<DelegatedCredential>;
}
