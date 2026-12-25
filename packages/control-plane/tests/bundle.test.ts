/** A bundle is checked before anything in it is read; why it is refused depends on the first check it fails. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, cryptoRegistry } from '@ameen/kernel';
import { createLocalSigner } from '@ameen/trust';
import { BundleRefused, MAX_BUNDLE_CHARS, openBundle, sealBundle } from '../src/bundle/format.js';
import type { ControlPlaneDeps } from '../src/deps.js';

const signerOf = () => createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519').privateKey]);
const depsOf = (signer = signerOf()) => ({ signer, crypto: cryptoRegistry }) as unknown as ControlPlaneDeps;
const reason = (expected: string) => (error: unknown) => error instanceof BundleRefused && error.reason === expected;
const AT = '2026-12-25T00:00:00.000Z';

test('a bundle opens for the tenant it was made for, and for no other', async () => {
  const deps = depsOf();
  const bundle = JSON.parse(canonicalJson(await sealBundle(deps, 'demo-shop', AT, { roles: [{ id: 'a' }] })));
  assert.deepEqual((await openBundle(deps, bundle, 'demo-shop')).content, { roles: [{ id: 'a' }] });
  await assert.rejects(openBundle(deps, bundle, 'demo-bank'), reason('other_tenant'));
  await assert.rejects(openBundle(depsOf(), bundle, 'demo-shop'), reason('signature_invalid'), 'signed by another platform');
});

test('nothing of a bundle may be changed, added, left out or made to nest', async () => {
  const deps = depsOf();
  const bundle = JSON.parse(canonicalJson(await sealBundle(deps, 'demo-shop', AT, { roles: [] })));
  const { signature, manifest, ...rest } = bundle;
  const cases: [unknown, string][] = [
    [{ ...bundle, content: { roles: [{ id: 'owner' }] } }, 'content_changed'],
    [{ ...bundle, manifest: { ...manifest, tenantId: 'demo-bank' } }, 'signature_invalid'],
    [{ ...bundle, manifest: { ...manifest, exportedAt: '2027-01-01T00:00:00.000Z' } }, 'signature_invalid'],
    [{ ...bundle, manifest: { ...manifest, extra: 'x' } }, 'not_a_bundle'],
    [{ ...bundle, signature: { signatures: [] } }, 'signature_invalid'],
    [{ ...bundle, signature: null }, 'signature_invalid'],
    [{ ...rest, manifest }, 'not_a_bundle'],
    [{ ...bundle, note: 'x' }, 'not_a_bundle'],
    [{ ...bundle, format: 'ameen.tenant-bundle-v2' }, 'other_format'],
    [{ ...bundle, content: { text: 'x'.repeat(MAX_BUNDLE_CHARS) } }, 'too_large'],
    [JSON.parse(`{"format":"${bundle.format}","content":{"__proto__":{"admin":true}}}`), 'not_a_bundle'],
    [JSON.parse('{"a":'.repeat(4000) + '1' + '}'.repeat(4000)), 'not_a_bundle'],
    [[bundle], 'not_a_bundle'], [null, 'not_a_bundle'], ['text', 'not_a_bundle'],
  ];
  assert.ok(signature);
  for (const [value, expected] of cases) await assert.rejects(openBundle(deps, value, 'demo-shop'), reason(expected), expected);
});
