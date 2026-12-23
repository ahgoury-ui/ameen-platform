import type { ActorKind, AuthLevel, IsoTimestamp } from '../contracts/common.js';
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

/** An authenticated caller inside one tenant. */
export interface Principal {
  readonly kind: ActorKind;
  readonly id: string;
  readonly tenantId: TenantId;
  readonly authLevel: AuthLevel;
  readonly roles: readonly string[];
  /** What an agent or a delegated caller may do. */
  readonly scopes: readonly string[];
  readonly authenticatedAt: IsoTimestamp;
  readonly expiresAt?: IsoTimestamp;
}

/** A short-lived credential for one downstream system, issued so that the call runs as the customer. */
export interface DelegatedCredential {
  readonly token: SecretValue;
  readonly audience: string;
  readonly expiresAt: IsoTimestamp;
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
  /** `credential_missing` when the tenant has no token exchange set up for the audience. */
  exchangeCustomerToken(scope: TenantScope, principal: Principal, audience: string): Promise<DelegatedCredential>;
}
