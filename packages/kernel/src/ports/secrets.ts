import type { SecretRef } from '../config/secret-ref.js';
import type { SecretValue } from '../secret-value.js';
import type { PlatformScope, TenantScope } from '../tenant/scope.js';

/**
 * Turns a reference into a value at the moment of use. With a tenant scope the adapter resolves
 * only what that tenant may use; platform secrets (database, signing keys) need the platform scope.
 * `credential_missing` when the reference cannot be resolved; the error never contains the value.
 */
export interface SecretsPort {
  resolve(scope: TenantScope | PlatformScope, ref: SecretRef): Promise<SecretValue>;
}
