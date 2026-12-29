import { cryptoRegistry, type AeadKey, type CryptoRegistry } from '../crypto/index.js';
import { ErrorCodes, PlatformError } from '../errors.js';
import type { KeyServicePort, KeyUse } from '../ports/keys.js';
import { assertPlatformScope, tenantIdOf } from '../tenant/context.js';
import type { TenantId } from '../tenant/scope.js';

/** Where a key service that runs in this process keeps the wrapping keys of tenants: one or more versions each. */
export interface KeyVault {
  /** Every version there is, lowest first. */
  read(tenantId: TenantId): Promise<readonly { readonly version: number; readonly key: Uint8Array }[]>;
  /** Keeps a version unless there is one with that number already, and returns the one that is kept: another node may have been first. */
  add(tenantId: TenantId, version: number, key: Uint8Array): Promise<Uint8Array>;
  remove(tenantId: TenantId): Promise<void>;
}

/** Forgets everything with the process. For tests and for a store that does the same. */
export function memoryKeyVault(): KeyVault {
  const kept = new Map<string, Map<number, Uint8Array>>();
  return {
    read: async (tenantId) => [...(kept.get(tenantId) ?? [])].map(([version, key]) => ({ version, key })).sort((a, b) => a.version - b.version),
    async add(tenantId, version, key) {
      const versions = kept.get(tenantId) ?? new Map<number, Uint8Array>();
      kept.set(tenantId, versions);
      if (!versions.has(version)) versions.set(version, key);
      return versions.get(version) as Uint8Array;
    },
    remove: async (tenantId) => void kept.delete(tenantId),
  };
}

const ALG = 'aes-256-gcm';
const KEY_BYTES = 32;
const VERSION = /^w([1-9]\d{0,8})$/;
const missing = (): PlatformError => new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'key service: the key of this tenant is not there');

/** What a wrapped key is bound to. */
function boundTo(tenantId: TenantId, use: KeyUse): string {
  return JSON.stringify(['ameen.wrapped-key.v1', tenantId, use.purpose, use.keyId]);
}

/**
 * A key service inside this process: a wrapping key per tenant in a vault. It is as good as the
 * place the vault keeps them in. `name` goes into what it wraps, so that a deployment that moves
 * to another service sees which wrapped keys are not its own.
 */
export function createLocalKeyService(vault: KeyVault, options: { readonly name?: string; readonly crypto?: CryptoRegistry } = {}): KeyServicePort {
  const { name = 'local', crypto = cryptoRegistry } = options;
  const keyOf = (version: number, bytes: Uint8Array): AeadKey => crypto.importSecretKey({ alg: ALG, kid: `w${version}`, bytes });
  const newest = async (tenantId: TenantId): Promise<{ readonly version: number; readonly key: Uint8Array } | undefined> => (await vault.read(tenantId)).at(-1);
  const make = async (tenantId: TenantId, version: number): Promise<{ readonly version: number; readonly key: Uint8Array }> => ({ version, key: await vault.add(tenantId, version, crypto.randomBytes(KEY_BYTES)) });
  return {
    async wrap(scope, use, key) {
      const tenantId = tenantIdOf(scope);
      const { version, key: bytes } = (await newest(tenantId)) ?? (await make(tenantId, 1));
      return { by: `${name}:${version}`, sealed: crypto.encrypt(keyOf(version, bytes), key, { aad: boundTo(tenantId, use) }) };
    },
    async unwrap(scope, use, wrapped) {
      const tenantId = tenantIdOf(scope);
      const version = Number(VERSION.exec(String(wrapped?.sealed?.kid))?.[1]);
      const found = (await vault.read(tenantId)).find((one) => one.version === version);
      if (!found) throw missing();
      return crypto.decrypt(keyOf(found.version, found.key), wrapped.sealed, { aad: boundTo(tenantId, use), allow: [ALG] });
    },
    async current(scope) {
      const found = await newest(tenantIdOf(scope));
      return found && `${name}:${found.version}`;
    },
    async rotate(scope, tenantId) {
      assertPlatformScope(scope);
      const last = (await newest(tenantId))?.version ?? 0;
      // Another node may have made the same version at this moment: then that one is the new key.
      return `${name}:${(await make(tenantId, last + 1)).version}`;
    },
    async destroy(scope, tenantId) {
      assertPlatformScope(scope);
      await vault.remove(tenantId);
    },
  };
}
