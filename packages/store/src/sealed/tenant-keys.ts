import { cryptoRegistry, tenantIdOf, type CryptoRegistry, type TenantKeysPort, type TenantScope } from '@ameen/kernel';
import type { Keyrings } from './keyrings.js';

/** The port of the kernel, and what only whoever holds the store itself asks. */
export interface StoreKeys extends TenantKeysPort {
  /** Whether what is sealed for the tenant can be opened: `false` when its keys are there and the key that wraps them is not. Makes no key and writes nothing. */
  opens(scope: TenantScope): Promise<boolean>;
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
    opens: async (scope) => keyrings.opens(tenantIdOf(scope)),
  };
}
