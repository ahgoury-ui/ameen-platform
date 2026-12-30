/**
 * A report of an examination and the time of the key it was signed with: it is held against the
 * time its signature names, one from before against the time it says it was made at, and keys that
 * cannot be had say nothing about it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, createLocalSigningService, createManualClock, cryptoRegistry, tenantScope, type JsonObject, type PublicKeyRecord, type SigningKey, type StoragePort } from '@ameen/kernel';
import { createLocalSigner, type LedgerSigner } from '@ameen/trust';
import { REPORT_FORMAT, createReportShelf, type ModelReport } from '../src/lifecycle/report.js';

const START = Date.parse('2026-12-25T00:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const scope = tenantScope('demo-shop');
const key = (): SigningKey => cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-a' }).privateKey;
const report = (id: string, madeAt: string): ModelReport => ({ format: REPORT_FORMAT, id, kind: 'examination', rollout: 'r-1', model: { fingerprint: 'f-1' }, engine: 'e', madeAt, passed: true, problems: [] }) as unknown as ModelReport;

/** Documents in memory: what the shelf needs of the store. */
function documents(): StoragePort['documents'] {
  const held = new Map<string, JsonObject>();
  return {
    get: async (_scope: unknown, collection: string, id: string) => (held.has(`${collection}/${id}`) ? { value: held.get(`${collection}/${id}`), version: 1 } : undefined),
    put: async (_scope: unknown, collection: string, id: string, value: JsonObject) => void held.set(`${collection}/${id}`, value),
    delete: async (_scope: unknown, collection: string, id: string) => held.delete(`${collection}/${id}`),
  } as unknown as StoragePort['documents'];
}

/** A platform that vouches for the key up to `notAfter`. It is not asked to sign here. */
const platform = (signing: SigningKey, notAfter: string): LedgerSigner => ({
  sign: () => Promise.reject(new Error('not asked to sign')),
  publicKeys: async () => [{ ...cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(signing)), notAfter } as PublicKeyRecord],
});

test('a report signed under a key after its end does not hold, whatever time the report gives for itself; one signed in its time does', async () => {
  const signing = key();
  const store = documents();
  const end = iso(START + HOUR);
  const shelf = (signer: LedgerSigner) => createReportShelf({ documents: store, scope, signer, crypto: cryptoRegistry });
  await shelf(createLocalSigner([signing], { clock: createManualClock(START + HOUR - 1) })).put(report('in-time', iso(START)));
  // Whoever holds the key after its end says the report was made before it.
  await shelf(createLocalSigner([signing], { clock: createManualClock(START + HOUR) })).put(report('late', iso(START)));
  const reader = shelf(platform(signing, end));
  assert.equal((await reader.get('in-time'))?.valid, true);
  assert.equal((await reader.get('late'))?.valid, false);
  assert.equal((await reader.look('late'))?.signed, 'not_valid');
});

test('a report from before signatures named their time is held against the time it was made at', async () => {
  const signing = key();
  const store = documents();
  const service = createLocalSigningService([{ key: signing }]);
  const before: LedgerSigner = { sign: (message) => service.sign([{ alg: 'ed25519', kid: 'ledger-a' }], message), publicKeys: async () => (await service.keys()).signing };
  const end = iso(START + HOUR);
  const shelf = (signer: LedgerSigner) => createReportShelf({ documents: store, scope, signer, crypto: cryptoRegistry });
  await shelf(before).put(report('in-time', iso(START + HOUR - 1)));
  await shelf(before).put(report('late', end));
  const reader = shelf(platform(signing, end));
  assert.equal((await reader.get('in-time'))?.valid, true);
  assert.equal((await reader.get('late'))?.valid, false);
});

test('while the keys cannot be had a report is not called invalid: it is unchecked, and whoever needs it valid is told that the signing service is away', async () => {
  const signing = key();
  const store = documents();
  await createReportShelf({ documents: store, scope, signer: createLocalSigner([signing]), crypto: cryptoRegistry }).put(report('r', iso(START)));
  const away: LedgerSigner = { sign: () => Promise.reject(new Error('not asked to sign')), publicKeys: () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'the signing service is away')) };
  const reader = createReportShelf({ documents: store, scope, signer: away, crypto: cryptoRegistry });
  await assert.rejects(reader.get('r'), (error: unknown) => error instanceof PlatformError && error.code === ErrorCodes.UNAVAILABLE);
  assert.equal((await reader.look('r'))?.signed, 'unchecked');
});
