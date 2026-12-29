import type { Ciphertext } from '../crypto/values.js';
import type { PlatformScope, TenantId, TenantScope } from '../tenant/scope.js';

/** What a wrapped key is for. It is authenticated with the wrapped key: one made for another tenant, purpose or id does not open. */
export interface KeyUse {
  readonly purpose: string;
  readonly keyId: string;
}

/** A key of the platform, wrapped under a key that only the key service has. */
export interface WrappedKey {
  /** The wrapping key and its version, as the service names it. */
  readonly by: string;
  readonly sealed: Ciphertext;
}

/**
 * Keeps one wrapping key per tenant and never gives it out. The platform makes its own keys, has
 * them wrapped here, and stores only the wrapped form. Whoever destroys a tenant's wrapping key
 * makes everything that was ever sealed for that tenant unreadable, in every copy.
 *
 * Failures: `credential_missing` when the tenant's key is not there (destroyed, or never made
 * here), `integrity_failed` when a wrapped key does not open, `unavailable` when the service does
 * not answer. No error holds key material.
 */
export interface KeyServicePort {
  /** Wraps under the tenant's current wrapping key, and makes that key when the tenant has none. */
  wrap(scope: TenantScope, use: KeyUse, key: Uint8Array): Promise<WrappedKey>;
  unwrap(scope: TenantScope, use: KeyUse, wrapped: WrappedKey): Promise<Uint8Array>;
  /** The name `wrap` would put into `by` now; `undefined` when the tenant has no key. A wrapped key under another name is due to be wrapped again. */
  current(scope: TenantScope): Promise<string | undefined>;
  /** Makes a new version of the tenant's wrapping key. Earlier versions go on unwrapping. Returns its name. */
  rotate(scope: PlatformScope, tenantId: TenantId): Promise<string>;
  /** Removes every version of the tenant's wrapping key. Done twice, it does nothing the second time. */
  destroy(scope: PlatformScope, tenantId: TenantId): Promise<void>;
}

/**
 * What the platform keeps for a tenant under keys of its own. `digest` is a keyed digest that only
 * somebody with the tenant's key can compute, for naming a person where a plain one could be guessed.
 */
export interface TenantKeysPort {
  digest(scope: TenantScope, purpose: string, text: string): Promise<string>;
  /** Makes a new data key for the tenant. What is sealed already stays readable and moves to the new key when it is written. */
  rotate(scope: TenantScope): Promise<void>;
}
