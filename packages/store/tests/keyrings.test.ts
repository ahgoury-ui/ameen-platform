/** Two things of sealing that only show between two moments, or in a row nobody writes through the store. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, cryptoRegistry, type TenantId } from '@ameen/kernel';
import type { KvBackend } from '../src/backend.js';
import { TEXT_MARK, isSealedText, openText, sealText } from '../src/sealed/envelope.js';
import { Keyrings } from '../src/sealed/keyrings.js';
import { Ring } from '../src/sealed/ring.js';

const TENANT = 'seal-a' as TenantId;

test('the keys of a tenant that lie among its rows go under the mark of its erasure and by no deletion without it, which would meet a tenant made again since', async () => {
  const calls: string[] = [];
  const kv = new Proxy({}, { get: (_, method: string) => async (...args: unknown[]) => (calls.push(`kv.${method} ${String(args[1])}`), []) }) as KvBackend;
  const keyrings = new Keyrings(kv, { keys: { inStore: [] } }, undefined, () => undefined, {
    eraseKeys: async (tenantId, mark) => void calls.push(`erase ${tenantId} under ${mark}`),
    holds: async () => false,
    sealed: async () => false,
  });
  await keyrings.destroy(TENANT, 'mark-1');
  assert.deepEqual(calls, ['erase seal-a under mark-1']);
});

test('sealed is what begins as the platform writes it, to the letter: a row that begins otherwise is not opened, and is refused for a tenant of which everything is sealed', () => {
  const ring = (strict: boolean): Ring => new Ring(TENANT, 'data-1s', new Map([['data-1s', new Uint8Array(32).fill(7)]]), cryptoRegistry, 0, strict);
  const sealed = sealText(ring(true), 'kv', 'notes', 'n1', '"kept"');
  assert.ok(sealed.startsWith(TEXT_MARK));
  assert.equal(openText(ring(true), 'kv', 'notes', 'n1', sealed), '"kept"');
  for (const moved of [` ${sealed}`, `\n${sealed}`, sealed.replace('{"$sealed":', '{ "$sealed":'), sealed.replace('{"$sealed":', '{"$sealed" :')]) {
    assert.equal(isSealedText(moved), false);
    assert.throws(() => openText(ring(true), 'kv', 'notes', 'n1', moved), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.INTEGRITY_FAILED);
    assert.equal(openText(ring(false), 'kv', 'notes', 'n1', moved), moved, 'it is a row from before, as it is, and not what was sealed');
  }
});
