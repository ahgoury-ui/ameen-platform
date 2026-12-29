/** The index of what is kept about a person: found whole, only by its tenant, and without the person's name in it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPersonIndex, cryptoRegistry, personKey, tenantScope, type KeyValueStore, type KvEntry, type TenantScope } from '../src/index.js';

/** Gives a page of two at most, whatever is asked for. */
function pages(): KeyValueStore & { readonly names: () => string[] } {
  const kept = new Map<string, true>();
  const at = (scope: TenantScope, namespace: string, key: string): string => `${scope.tenantId}/${namespace}/${key}`;
  return {
    names: () => [...kept.keys()],
    set: async (scope: TenantScope, namespace: string, key: string) => (kept.set(at(scope, namespace, key), true), 1),
    delete: async (scope: TenantScope, namespace: string, key: string) => kept.delete(at(scope, namespace, key)),
    async list(scope: TenantScope, namespace: string, { prefix = '', cursor = '' }: { prefix?: string; cursor?: string } = {}) {
      const start = at(scope, namespace, '');
      const found = [...kept.keys()].filter((name) => name.startsWith(start + prefix) && name.slice(start.length) > cursor).sort().slice(0, 3);
      const items = found.slice(0, 2).map((name) => ({ key: name.slice(start.length), value: 1, version: 1 }) as KvEntry);
      return { items, ...(found.length > 2 ? { cursor: items.at(-1)?.key as string } : {}) };
    },
  } as unknown as KeyValueStore & { readonly names: () => string[] };
}

test('everything noted about a person is found, over as many pages as it takes, and nothing of another person or tenant', async () => {
  const kv = pages();
  const index = createPersonIndex(kv, cryptoRegistry, 'x.persons');
  const [shop, bank] = [tenantScope('demo-shop'), tenantScope('demo-bank')];
  for (const name of ['a', 'b', 'c.d', 'e', 'f']) await index.add(shop, 'ana', name);
  await index.add(shop, 'ben', 'of-ben');
  await index.add(bank, 'ana', 'of-the-bank');
  assert.deepEqual(await index.names(shop, 'ana'), ['a', 'b', 'c.d', 'e', 'f']);
  assert.deepEqual(await index.names(bank, 'ana'), ['of-the-bank']);
  await index.remove(shop, 'ana', 'c.d');
  await index.removeKeyed(shop, personKey(cryptoRegistry, shop, 'ana'), 'a');
  assert.deepEqual(await index.names(shop, 'ana'), ['b', 'e', 'f']);
  assert.deepEqual(await index.names(shop, 'ben'), ['of-ben']);
  assert.equal(kv.names().some((name) => /ana|ben\./.test(name)), false, 'the store does not say who it is');
  assert.notEqual(personKey(cryptoRegistry, shop, 'ana'), personKey(cryptoRegistry, bank, 'ana'), 'nor that two tenants know the same person');
});
