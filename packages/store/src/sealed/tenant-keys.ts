import { cryptoRegistry, tenantIdOf, type CryptoRegistry, type TenantKeysPort } from '@ameen/kernel';
import type { Keyrings } from './keyrings.js';

/** What other modules may ask of a tenant's keys. They never get a key. */
export function tenantKeys(keyrings: Keyrings, crypto: CryptoRegistry = cryptoRegistry): TenantKeysPort {
  return {
    async digest(scope, purpose, text) {
      const { ring, first } = await keyrings.load(tenantIdOf(scope), `digest.${purpose}`);
      const tag = crypto.mac(ring.macKey(first), text);
      return `${tag.alg}:${tag.value}`;
    },
    rotate: async (scope) => keyrings.rotate(tenantIdOf(scope)),
  };
}
