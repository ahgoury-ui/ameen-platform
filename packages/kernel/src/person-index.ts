/**
 * Which entries of a key-value namespace are about which person. What is kept under the digest of a
 * session, a token or a key cannot be found again by whom it is about; an index names it under a
 * digest of the person, so that a request about their data reaches it without reading what is kept
 * about everybody else. An index holds digests and names, no personal data in clear.
 */
import type { CryptoRegistry } from './crypto/index.js';
import type { KeyValueStore } from './ports/storage.js';
import { tenantIdOf } from './tenant/context.js';
import type { TenantScope } from './tenant/scope.js';

const PAGE = 500;

/** A person of a tenant as a key: a pseudonym, bound to the tenant. */
export function personKey(crypto: Pick<CryptoRegistry, 'hash'>, scope: TenantScope, subjectId: string): string {
  return crypto.hash('sha-256', `ameen.person-v1\n${tenantIdOf(scope)}\n${subjectId}`).value;
}

export interface PersonIndex {
  /** Notes that `name` is about the person. Written before the thing itself, so that nothing is ever kept that cannot be found. */
  add(scope: TenantScope, subjectId: string, name: string, options?: { readonly ttlMs?: number }): Promise<void>;
  names(scope: TenantScope, subjectId: string): Promise<readonly string[]>;
  remove(scope: TenantScope, subjectId: string, name: string): Promise<void>;
  /** The same for whoever holds only the key of the person. */
  removeKeyed(scope: TenantScope, key: string, name: string): Promise<void>;
}

export function createPersonIndex(kv: Pick<KeyValueStore, 'set' | 'list' | 'delete'>, crypto: Pick<CryptoRegistry, 'hash'>, namespace: string): PersonIndex {
  const removeKeyed: PersonIndex['removeKeyed'] = async (scope, key, name) => void (await kv.delete(scope, namespace, `${key}.${name}`));
  return Object.freeze({
    async add(scope, subjectId, name, { ttlMs } = {}) {
      await kv.set(scope, namespace, `${personKey(crypto, scope, subjectId)}.${name}`, 1, ttlMs === undefined ? {} : { ttlMs });
    },
    async names(scope, subjectId) {
      const prefix = `${personKey(crypto, scope, subjectId)}.`;
      const found: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await kv.list(scope, namespace, { prefix, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
        found.push(...page.items.map(({ key }) => key.slice(prefix.length)));
        cursor = page.cursor;
      } while (cursor !== undefined);
      return found;
    },
    remove: (scope, subjectId, name) => removeKeyed(scope, personKey(crypto, scope, subjectId), name),
    removeKeyed,
  } satisfies PersonIndex);
}
