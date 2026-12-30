/**
 * A bundle and the time of the key it was signed with: it is held against the time its signature
 * names, one from before against the time it says it was exported at, and keys that cannot be had
 * say nothing about it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, canonicalJson, createLocalSigningService, createManualClock, cryptoRegistry, type PublicKeyRecord, type SigningKey } from '@ameen/kernel';
import { createLocalSigner, type LedgerSigner } from '@ameen/trust';
import { BundleRefused, openBundle, sealBundle } from '../src/bundle/format.js';
import type { ControlPlaneDeps } from '../src/deps.js';

const START = Date.parse('2026-12-25T00:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const depsOf = (signer: LedgerSigner) => ({ signer, crypto: cryptoRegistry }) as unknown as ControlPlaneDeps;
const refusedFor = (expected: string) => (error: unknown) => error instanceof BundleRefused && error.reason === expected;
const key = (): SigningKey => cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-a' }).privateKey;
/** A platform that vouches for the key up to `notAfter`. It is not asked to sign here. */
const platform = (signing: SigningKey, notAfter: string): LedgerSigner => ({
  sign: () => Promise.reject(new Error('not asked to sign')),
  publicKeys: async () => [{ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(signing)), notAfter } as PublicKeyRecord],
});
const sealed = async (signer: LedgerSigner, exportedAt: string): Promise<unknown> => JSON.parse(canonicalJson(await sealBundle(depsOf(signer), 'demo-shop', exportedAt, { roles: [] })));

test('a bundle signed under a key after its end is refused, whatever time the bundle gives for itself; one signed in its time opens', async () => {
  const signing = key();
  const end = iso(START + HOUR);
  const inTime = await sealed(createLocalSigner([signing], { clock: createManualClock(START + HOUR - 1) }), iso(START));
  assert.deepEqual((await openBundle(depsOf(platform(signing, end)), inTime, 'demo-shop')).content, { roles: [] });
  // Whoever holds the key after its end says the bundle was exported before it.
  const late = await sealed(createLocalSigner([signing], { clock: createManualClock(START + HOUR) }), iso(START));
  await assert.rejects(openBundle(depsOf(platform(signing, end)), late, 'demo-shop'), refusedFor('signature_invalid'));
});

test('a bundle from before signatures named their time is held against the time it was exported at', async () => {
  const signing = key();
  const service = createLocalSigningService([{ key: signing }]);
  const before: LedgerSigner = { sign: (message) => service.sign([{ alg: 'ed25519', kid: 'ledger-a' }], message), publicKeys: async () => (await service.keys()).signing };
  const end = iso(START + HOUR);
  const inTime = (await sealed(before, iso(START + HOUR - 1))) as { signature: { signedAt?: string } };
  assert.equal(inTime.signature.signedAt, undefined);
  assert.deepEqual((await openBundle(depsOf(platform(signing, end)), inTime, 'demo-shop')).content, { roles: [] });
  await assert.rejects(openBundle(depsOf(platform(signing, end)), await sealed(before, end), 'demo-shop'), refusedFor('signature_invalid'));
});

test('while the keys cannot be had a bundle is not called invalid: the caller is told that the signing service is away', async () => {
  const signing = key();
  const bundle = await sealed(createLocalSigner([signing]), iso(START));
  const away: LedgerSigner = { sign: () => Promise.reject(new Error('not asked to sign')), publicKeys: () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'the signing service is away')) };
  await assert.rejects(openBundle(depsOf(away), bundle, 'demo-shop'), (error: unknown) => error instanceof PlatformError && !(error instanceof BundleRefused) && error.code === ErrorCodes.UNAVAILABLE);
});
