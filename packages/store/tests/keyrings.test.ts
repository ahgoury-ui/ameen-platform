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

test('an envelope whose form is damaged is damage, whatever the damage: it is told from a key that is not there, and from nothing else', () => {
  const ring = new Ring(TENANT, 'data-1s', new Map([['data-1s', new Uint8Array(32).fill(7)]]), cryptoRegistry, 0, true);
  const whole = JSON.parse(sealText(ring, 'kv', 'notes', 'n1', '"kept"')) as { $sealed: Record<string, unknown> };
  const codeOf = (sealed: unknown): string => {
    try {
      return openText(ring, 'kv', 'notes', 'n1', JSON.stringify({ $sealed: sealed }));
    } catch (error) {
      return (error as PlatformError).code;
    }
  };
  assert.equal(codeOf(whole.$sealed), '"kept"');
  const { nonce: _nonce, ...noNonce } = whole.$sealed;
  const { alg: _alg, ...noAlgorithm } = whole.$sealed;
  const damaged: Record<string, unknown> = {
    'an algorithm the platform never seals with': { ...whole.$sealed, alg: 'chacha20-poly1305' },
    'an algorithm nobody knows': { ...whole.$sealed, alg: 'rot13' },
    'no algorithm': noAlgorithm,
    'no nonce': noNonce,
    'a nonce that is a number': { ...whole.$sealed, nonce: 7 },
    'a tag that is no base64url': { ...whole.$sealed, tag: '***' },
    'a ciphertext that is a list': { ...whole.$sealed, ciphertext: ['x'] },
    'a text': 'x',
    'a number': 7,
    'a list': [whole.$sealed],
    'a tag cut short': { ...whole.$sealed, tag: String(whole.$sealed['tag']).slice(2) },
  };
  for (const [name, sealed] of Object.entries(damaged)) assert.equal(codeOf(sealed), ErrorCodes.INTEGRITY_FAILED, name);
  // A key another node may have made since is not damage: the caller loads the keys again.
  assert.equal(codeOf({ ...whole.$sealed, kid: 'data-9s' }), ErrorCodes.CREDENTIAL_MISSING);
});
