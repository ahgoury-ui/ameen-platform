import { cryptoRegistry, tenantIdOf, type CryptoRegistry, type TenantKeysPort, type TenantScope } from '@ameen/kernel';
import type { Keyrings, KeysState } from './keyrings.js';

/** The port of the kernel, and what only whoever holds the store itself asks. */
export interface StoreKeys extends TenantKeysPort {
  /** Whether what is sealed for the tenant can be opened, and if not, in which way. Makes no key and writes nothing. */
  state(scope: TenantScope): Promise<KeysState>;
}

/** What other modules may ask of a tenant's keys. They never get a key. */
export function tenantKeys(keyrings: Keyrings, crypto: CryptoRegistry = cryptoRegistry): StoreKeys {
  return {
    async digest(scope, purpose, text) {
      const { ring, first } = await keyrings.load(tenantIdOf(scope), `digest.${purpose}`);
      const tag = crypto.mac(ring.macKey(first), text);
      return `${tag.alg}:${tag.value}`;
    },
    rotate: async (scope) => keyrings.rotate(tenantIdOf(scope)),
    state: async (scope) => keyrings.state(tenantIdOf(scope)),
  };
}
