/**
 * Signing through a service behind the kernel's port: the service in this process, and a stand-in
 * for one outside that is slow, away, or answers wrongly. Whatever goes wrong signs nothing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ErrorCodes,
  createCryptoRegistry,
  createLocalSigningService,
  createManualClock,
  cryptoRegistry,
  isPlatformError,
  type CompositeSignature,
  type Signature,
  type SigningServicePort,
} from '@ameen/kernel';
import { checkSignature, checkpointMessage, createServiceSigner, importVerifyKeys, recordDigest, verifyLedgerExport, type CheckpointStatement, type LedgerRecord, type SignerNotice } from '../src/index.js';
import { START, appendEntries, entry, executedReceipt, exportText, fixture, recordsOf, rejectsWith, signingKeys } from './helpers.js';

type Fault = 'none' | 'slow' | 'away' | 'refuses' | 'other_message' | 'other_key' | 'part_dropped' | 'not_a_signature' | 'no_keys' | 'bad_keys';

/** What stands in for a signing service outside the platform: it holds the keys, counts what it is asked, and fails as it is told to. */
function standIn(kid = 'svc-1') {
  const inner = createLocalSigningService(signingKeys(kid).map((key) => ({ key })));
  const stranger = createLocalSigningService(signingKeys(kid).map((key) => ({ key })));
  const state: { fault: Fault; signed: number; asked: number } = { fault: 'none', signed: 0, asked: 0 };
  const never = new Promise<never>(() => undefined);
  const service: SigningServicePort = {
    async keys() {
      state.asked += 1;
      if (state.fault === 'slow') return never;
      if (state.fault === 'away' || state.fault === 'no_keys') throw new Error('connect ECONNREFUSED');
      if (state.fault === 'bad_keys') return { signing: [{ alg: 'ed25519', kid, spki: 'AAAA' }], earlier: [] };
      return inner.keys();
    },
    async sign(keys, message) {
      state.signed += 1;
      const { fault } = state;
      if (fault === 'slow') return never;
      if (fault === 'away') throw new Error('connect ECONNREFUSED');
      if (fault === 'refuses') throw new TypeError('500 from the service');
      if (fault === 'other_message') return inner.sign(keys, `${message} `);
      if (fault === 'other_key') return stranger.sign(keys, message);
      if (fault === 'part_dropped') return inner.sign(keys.slice(0, 1), message);
      if (fault === 'not_a_signature') return { alg: 'ed25519', kid, value: 'AAAA' } as Signature;
      return inner.sign(keys, message);
    },
  };
  return { service, state };
}

const signatureOf = (record: LedgerRecord): Signature | CompositeSignature => record.body['signature'] as unknown as Signature | CompositeSignature;
const kidsOf = (record: LedgerRecord): string[] => {
  const signature = signatureOf(record);
  return 'signatures' in signature ? signature.signatures.map(({ alg, kid }) => `${alg}:${kid}`) : [`${signature.alg}:${signature.kid}`];
};

test('checkpoints, receipts and the export of a ledger are signed by a signing service behind the port, and verify in the platform and offline', async () => {
  const { service, state } = standIn();
  const signer = createServiceSigner(service, { timeoutMs: 500 });
  const f = await fixture({ signer, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 4);
  await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  const lines = await exportText(f, f.shop);
  const checkpoints = recordsOf(lines).filter((record) => record.kind === 'checkpoint');
  assert.ok(checkpoints.length >= 2 && state.signed >= checkpoints.length + 2, 'every checkpoint, the receipt and the export were signed by the service');
  for (const checkpoint of checkpoints) assert.deepEqual(kidsOf(checkpoint), signingKeys().map((key) => `${key.alg}:svc-1`), 'with every key the runtime has');
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  const offline = verifyLedgerExport(lines, { trustedKeys: await signer.publicKeys() });
  assert.deepEqual([offline.ok, offline.notices], [true, []]);
  assert.ok(await f.ledger.getReceipt(f.shop, 'r-1'));
  // The keys are asked for once in the time they are kept, not for every signature.
  assert.equal(state.asked, 1);
});

for (const fault of ['slow', 'away', 'refuses', 'other_message', 'other_key', 'part_dropped', 'not_a_signature'] as const) {
  test(`a signing service that is ${fault.replace('_', ' ')}: no checkpoint is stored, the ledger of that tenant stops at its limit and says so, and goes on when the service is back`, async (t) => {
    if (fault === 'part_dropped' && signingKeys().length < 2) return t.skip('this runtime signs with one key, so no part can be dropped');
    const { service, state } = standIn();
    const failures: [string, unknown][] = [];
    const f = await fixture({ signer: createServiceSigner(service, { timeoutMs: 40 }), checkpointEvery: 2, maxUnsigned: 4, onCheckpointFailure: (ledger, error) => void failures.push([ledger, error]) });
    await appendEntries(f, f.shop, 2);
    const before = (await f.ledger.verify(f.shop)).checkpoints;
    assert.equal(before, 1);
    state.fault = fault;
    // Up to the limit the records are taken and each missed checkpoint is told, with the ledger it is of.
    await appendEntries(f, f.shop, 4, 3);
    assert.ok(failures.length >= 1 && failures.every(([ledger]) => ledger === 'tenant/demo-shop'));
    const expected = fault === 'slow' || fault === 'away' || fault === 'refuses' ? ErrorCodes.UNAVAILABLE : ErrorCodes.SIGNATURE_INVALID;
    assert.ok(failures.every(([, error]) => isPlatformError(error) && error.code === expected), `each failure is ${expected}: ${failures.map(([, error]) => String(error)).join('; ')}`);
    // Past it nothing is recorded: the append is refused, and so is a receipt, which is never stored unsigned.
    const refused = await rejectsWith(f.ledger.append(f.shop, entry(7)), ErrorCodes.UNAVAILABLE);
    assert.match(refused.message, /a checkpoint cannot be written/);
    await rejectsWith(f.ledger.writeReceipt(f.shop, executedReceipt('r-1')), expected);
    const stored = await f.ledger.verify(f.shop);
    assert.deepEqual([stored.checkpoints, stored.findings, stored.records], [before, [], 7], 'nothing that the service answered wrongly was stored');
    // Another tenant is stopped by the same signer only at its own limit: the signer is one for all.
    await appendEntries(f, f.hotel, 4);
    await rejectsWith(f.ledger.append(f.hotel, entry(5)), ErrorCodes.UNAVAILABLE);

    state.fault = 'none';
    await f.ledger.append(f.shop, entry(7));
    await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
    const after = await f.ledger.verify(f.shop);
    assert.deepEqual(after.findings, []);
    assert.ok(after.checkpoints > before);
    assert.equal(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).ok, true);
  });
}

test('a signing service whose list of keys is away or cannot be used: nothing is signed and nothing is checked, everybody who waited is told, and the next call asks again', async () => {
  for (const fault of ['no_keys', 'bad_keys', 'slow'] as const) {
    const { service, state } = standIn();
    state.fault = fault;
    const signer = createServiceSigner(service, { timeoutMs: 40 });
    const waited = await Promise.allSettled([signer.sign('a'), signer.publicKeys(), signer.sign('b')]);
    assert.ok(waited.every((one) => one.status === 'rejected' && isPlatformError(one.reason) && one.reason.code === ErrorCodes.UNAVAILABLE), fault);
    assert.equal(state.asked, 1, 'one question for all who waited');
    assert.equal(state.signed, 0);
    state.fault = 'none';
    assert.ok(await signer.sign('a'));
    assert.equal(state.asked, 2);
  }
});

test('a receipt that is read while the signing service is away is not called damaged: the caller is told that the service is away, and nothing is reported about the ledger', async () => {
  const { service, state } = standIn();
  const clock = createManualClock(START);
  const reported: string[] = [];
  const f = await fixture({ signer: createServiceSigner(service, { timeoutMs: 40, clock }), clock, onIntegrityFailure: (ledger) => void reported.push(ledger) });
  await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  state.fault = 'away';
  clock.advance(60_000);
  await rejectsWith(f.ledger.getReceipt(f.shop, 'r-1'), ErrorCodes.UNAVAILABLE);
  await rejectsWith(f.ledger.verify(f.shop), ErrorCodes.UNAVAILABLE);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reported, []);
  state.fault = 'none';
  assert.ok(await f.ledger.getReceipt(f.shop, 'r-1'));
});

test('the list of keys is kept for thirty seconds and then asked for again, so a key the service retires is no longer used soon after', async () => {
  const { service, state } = standIn();
  const clock = createManualClock(START);
  const signer = createServiceSigner(service, { clock });
  await signer.sign('a');
  clock.advance(29_000);
  await signer.sign('b');
  assert.equal(state.asked, 1);
  clock.advance(2_000);
  await signer.sign('c');
  assert.equal(state.asked, 2);
});

test('a runtime without ML-DSA-65 signs with Ed25519 alone and says so once; one that has it and holds no such key says that', async () => {
  const lacking = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  const classical = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'k-1' }).privateKey;
  const notices: SignerNotice[] = [];
  const signer = createServiceSigner(createLocalSigningService([{ key: classical }], { crypto: lacking }), { crypto: lacking, onNotice: (code) => void notices.push(code) });
  const first = await signer.sign('a');
  await signer.sign('b');
  assert.equal(first.alg, 'ed25519');
  assert.deepEqual(notices, ['classical_only.runtime']);

  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const here: SignerNotice[] = [];
  const alone = createServiceSigner(createLocalSigningService([{ key: classical }]), { onNotice: (code) => void here.push(code) });
  await alone.sign('a');
  await alone.sign('b');
  assert.deepEqual(here, ['classical_only.no_key']);
  const quantum = cryptoRegistry.generateSigningKeyPair('ml-dsa-65', { kid: 'k-1' }).privateKey;
  const both = createServiceSigner(createLocalSigningService([{ key: classical }, { key: quantum }]), { onNotice: (code) => void here.push(code) });
  assert.equal((await both.sign('a')).alg, 'composite-v1');
  assert.deepEqual(here, ['classical_only.no_key'], 'nothing is said where both sign');
});

test('a ledger signed twice is checked on a runtime without ML-DSA-65: the Ed25519 part is checked, the other is named as not checked, and it is refused where both are demanded', async () => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const f = await fixture({ checkpointEvery: 2 });
  await appendEntries(f, f.shop, 4);
  const lines = await exportText(f, f.shop);
  const lacking = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  const result = verifyLedgerExport(lines, { trustedKeys: f.keys, crypto: lacking });
  assert.equal(result.ok, true);
  assert.deepEqual(result.notices, ['ml-dsa-65 signatures are present but cannot be checked by this runtime']);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: f.keys, crypto: lacking, requireAlgorithms: ['ed25519', 'ml-dsa-65'] }).ok, false);
});

test('one of the two signatures of a checkpoint taken off: what is left is no valid signature, as a composite of one part and as a plain one', async () => {
  if (!cryptoRegistry.isAvailable('ml-dsa-65')) return;
  const f = await fixture({ checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  const checkpoint = (await f.ledger.read(f.shop)).records.find((record) => record.kind === 'checkpoint');
  assert.ok(checkpoint);
  const statement = checkpoint.body['statement'] as unknown as CheckpointStatement;
  const signature = signatureOf(checkpoint) as CompositeSignature;
  const keys = importVerifyKeys(cryptoRegistry, f.keys);
  const check = (candidate: Signature | CompositeSignature) => checkSignature(candidate, checkpointMessage(statement), keys, { require: ['ed25519'], crypto: cryptoRegistry, at: statement.createdAt });
  assert.deepEqual(check(signature), []);
  const classical = signature.signatures.filter(({ alg }) => alg === 'ed25519');
  const invalid = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.SIGNATURE_INVALID;
  assert.throws(() => check({ ...signature, signatures: classical }), invalid, 'the Ed25519 part signed for both algorithms, and does not stand alone');
  assert.throws(() => check(classical[0] as Signature), invalid, 'nor is it a plain signature');
  // In the ledger that is a checkpoint that does not verify, also for a verifier that asks for Ed25519 alone.
  const stored = f.stream().events.find((event) => (event.data as { kind?: string }).kind === 'checkpoint');
  assert.ok(stored);
  const stripped = { ...checkpoint, body: { ...checkpoint.body, signature: { ...signature, signatures: classical } } } as unknown as LedgerRecord;
  (stored as { data: unknown }).data = { ...stripped, hash: recordDigest(cryptoRegistry, 'sha-256', stripped) };
  const result = await f.ledger.verify(f.shop);
  assert.ok(result.findings.some(({ code, sequence }) => code === 'checkpoint_invalid' && sequence === checkpoint.sequence), JSON.stringify(result.findings));
});
