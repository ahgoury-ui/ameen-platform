import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ErrorCodes,
  canonicalJson,
  cryptoRegistry,
  platformScope,
  tenantScope,
  withTenant,
  type Tenant,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import { PLATFORM_LEDGER, checkpointMessage, createLocalSigner, createTrust, verifyLedgerExport, type CheckpointStatement, type LedgerRecord, type LedgerSignature } from '../src/index.js';
import { HOTEL, SHOP, appendEntries, entry, exportText, fixture, recordsOf, rejectsWith, signingKeys } from './helpers.js';

const tenant = (id: string): Tenant => ({
  id: id as TenantId,
  displayName: id,
  mode: 'demo',
  status: 'active',
  residency: { restrict: false, home: 'local', allowed: [] },
  autonomyCeiling: 'L1',
  defaultLocale: 'en',
  locales: ['en'],
  packIds: [],
  privacy: { anonymiseModelInput: true },
  createdAt: '2026-12-24T00:00:00.000Z',
  updatedAt: '2026-12-24T00:00:00.000Z',
});

test('a record is hashed over its ledger, sequence, predecessor, time, kind and body, and the first one starts from the ledger name', async () => {
  const f = await fixture();
  const first = await f.ledger.append(f.shop, entry(1));
  const second = await f.ledger.append(f.shop, entry(2));
  const { records, bounds } = await f.ledger.read(f.shop);
  assert.deepEqual(bounds, { last: 2, firstRetained: 1 });
  const [one, two] = records as [LedgerRecord, LedgerRecord];
  // The format is a stored contract: these texts are written out here on purpose, not taken from the source.
  assert.deepEqual(one.previous, cryptoRegistry.hash('sha-256', 'ameen.ledger-genesis-v1\ntenant/demo-shop'));
  const { hash, ...rest } = two;
  assert.deepEqual(rest, { ledger: 'tenant/demo-shop', sequence: 2, previous: one.hash, recordedAt: '2026-12-24T08:00:00.000Z', kind: 'entry', body: { ...entry(2) } });
  assert.deepEqual(hash, cryptoRegistry.hash('sha-256', `ameen.ledger-record-v1\n${canonicalJson(rest)}`));
  assert.deepEqual([first, second], [{ sequence: 1, hash: one.hash }, { sequence: 2, hash: two.hash }]);
});

test('appends at once, from two nodes, make one chain: no sequence is used twice and nothing is lost', async () => {
  const a = await fixture();
  const b = await fixture({ storage: a.storage, clock: a.clock, signer: a.signer });
  const writes = Array.from({ length: 40 }, (_, n) => (n % 2 === 0 ? a : b).ledger.append(a.shop, entry(n)));
  const refs = await Promise.all(writes);
  assert.deepEqual(refs.map((ref) => ref.sequence).sort((x, y) => x - y), Array.from({ length: 40 }, (_, n) => n + 1));
  const { records } = await a.ledger.read(a.shop, { limit: 1000 });
  assert.deepEqual(records.map((record) => (record.body['data'] as { n: number }).n).sort((x, y) => x - y), Array.from({ length: 40 }, (_, n) => n));
  for (const [index, ref] of refs.entries()) assert.deepEqual(records[ref.sequence - 1]?.body['data'], { n: index }, 'each caller got the place of its own entry');
  const result = await b.ledger.verify(a.shop);
  assert.deepEqual(result.findings, []);
  assert.equal(result.records, 40);
});

test('an append without a real scope of the running tenant is refused before anything is stored', async () => {
  const f = await fixture();
  await rejectsWith(() => f.ledger.append({ tenantId: SHOP } as unknown as TenantScope, entry(1)), ErrorCodes.TENANT_SCOPE_VIOLATION, 'look-alike');
  await rejectsWith(() => f.ledger.append(undefined as unknown as TenantScope, entry(1)), ErrorCodes.TENANT_SCOPE_VIOLATION, 'missing');
  await rejectsWith(() => withTenant(tenant(HOTEL), () => f.ledger.append(f.shop, entry(1))), ErrorCodes.TENANT_SCOPE_VIOLATION, 'another tenant');
  await rejectsWith(() => withTenant(tenant(HOTEL), () => f.ledger.read(f.shop)), ErrorCodes.TENANT_SCOPE_VIOLATION, 'read across');
  await rejectsWith(() => f.ledger.append(platformScope() as unknown as TenantScope, entry(1)), ErrorCodes.TENANT_SCOPE_VIOLATION, 'platform scope as a tenant');
  for (const bad of [{ ...entry(1), type: 'Not A Type' }, { ...entry(1), actor: { kind: 'nobody', id: 'x' } }, { ...entry(1), occurredAt: '2026-12-24' }, { ...entry(1), subject: '' }, { ...entry(1), data: [] }]) {
    await rejectsWith(() => f.ledger.append(f.shop, bad as never), ErrorCodes.VALIDATION_FAILED);
  }
  await rejectsWith(() => f.ledger.append(f.shop, { ...entry(1), data: { when: new Date() } } as never), ErrorCodes.VALIDATION_FAILED, 'not JSON');
  assert.deepEqual(f.storage.calls.filter((call) => call === 'events.append'), []);
});

test('each tenant has its own chain', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 2);
  await appendEntries(f, f.hotel, 3);
  const shop = (await f.ledger.read(f.shop)).records;
  const hotel = (await f.ledger.read(f.hotel)).records;
  assert.deepEqual(shop.map((record) => [record.ledger, record.sequence]), [['tenant/demo-shop', 1], ['tenant/demo-shop', 2]]);
  assert.deepEqual(hotel.map((record) => record.sequence), [1, 2, 3]);
  assert.notDeepEqual(shop[0]?.previous, hotel[0]?.previous);
});

test('a checkpoint signs the position and hash of the record before it, and one is written every so many records', async () => {
  const f = await fixture({ checkpointEvery: 3 });
  await appendEntries(f, f.shop, 3);
  const { records } = await f.ledger.read(f.shop);
  assert.deepEqual(records.map((record) => record.kind), ['entry', 'entry', 'entry', 'checkpoint']);
  const checkpoint = records[3] as LedgerRecord;
  const statement = checkpoint.body['statement'] as unknown as CheckpointStatement;
  assert.deepEqual(statement, { ledger: 'tenant/demo-shop', sequence: 3, hash: records[2]?.hash, createdAt: '2026-12-24T08:00:00.000Z' });
  const signature = checkpoint.body['signature'] as unknown as LedgerSignature;
  const keys = f.keys.map((key) => cryptoRegistry.importPublicKey(key as never));
  assert.equal(checkpointMessage(statement), `ameen.ledger-checkpoint-v1\n${canonicalJson(statement)}`);
  // The signature names the time it was made at, and that time is signed in front of the message (decision 0118).
  assert.equal(signature.signedAt, '2026-12-24T08:00:00.000Z');
  const signedText = `ameen.signed-at-v1\n${signature.signedAt}\n${checkpointMessage(statement)}`;
  if (signature.alg === 'composite-v1') cryptoRegistry.verifyComposite(signature, signedText, keys as never, { require: ['ed25519'] });
  else cryptoRegistry.verify(signature, signedText, keys as never);
  // Every signature names its algorithm and its key, so a different signer later changes nothing stored.
  const parts = signature.alg === 'composite-v1' ? signature.signatures : [signature];
  for (const part of parts) assert.deepEqual(Object.keys(part).sort(), ['alg', 'kid', 'value']);

  // Another node, started later, counts on from what is stored instead of signing at once.
  const later = await fixture({ storage: f.storage, clock: f.clock, signer: f.signer, checkpointEvery: 3 });
  await appendEntries(later, f.shop, 2, 4);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind).slice(4), ['entry', 'entry']);
  await appendEntries(later, f.shop, 1, 6);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind).slice(4), ['entry', 'entry', 'entry', 'checkpoint']);
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
});

test('a checkpoint that cannot be signed leaves the appended record in place and is reported; one asked for rejects', async () => {
  const good = createLocalSigner(signingKeys());
  let broken = true;
  const failures: string[] = [];
  const signer = { publicKeys: () => good.publicKeys(), sign: async (message: string) => (broken ? Promise.reject(new Error('key service down')) : good.sign(message)) };
  const f = await fixture({ signer, checkpointEvery: 1, onCheckpointFailure: (ledger) => failures.push(ledger) });
  assert.equal((await f.ledger.append(f.shop, entry(1))).sequence, 1);
  assert.deepEqual(failures, ['tenant/demo-shop']);
  await assert.rejects(f.ledger.checkpoint(f.shop), /key service down/);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind), ['entry']);
  broken = false;
  await f.ledger.append(f.shop, entry(2));
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind), ['entry', 'entry', 'checkpoint']);
});

test('the hash algorithm can change in the middle of a chain: each record names its own', async () => {
  const old = await fixture();
  await appendEntries(old, old.shop, 2);
  const next = await fixture({ storage: old.storage, clock: old.clock, signer: old.signer, hashAlgorithm: 'sha3-256' });
  await appendEntries(next, old.shop, 2, 3);
  const { records } = await next.ledger.read(old.shop);
  assert.deepEqual(records.map((record) => [record.previous.alg, record.hash.alg]), [['sha-256', 'sha-256'], ['sha-256', 'sha-256'], ['sha-256', 'sha3-256'], ['sha3-256', 'sha3-256']]);
  assert.deepEqual((await next.ledger.verify(old.shop)).findings, []);
  const lines = await exportText(next, old.shop);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: old.keys }).ok, true);
  const strict = verifyLedgerExport(lines, { trustedKeys: old.keys, allowHashes: ['sha3-256'] });
  assert.deepEqual([...new Set(strict.findings.map((finding) => finding.code))], ['algorithm_refused']);
  assert.throws(() => createTrust({ storage: old.storage, signer: old.signer, hashAlgorithm: 'md5' as never }), { code: ErrorCodes.ALGORITHM_UNSUPPORTED });
});

test('a chain whose stored end does not match its hash is not continued', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 2);
  (f.stream().events[1]?.data as { body: { subject: string } }).body.subject = 'rules:changed-later';
  const restarted = await fixture({ storage: f.storage, clock: f.clock, signer: f.signer });
  await rejectsWith(() => restarted.ledger.append(f.shop, entry(3)), ErrorCodes.INTEGRITY_FAILED);
  assert.equal(f.stream().last, 2);
});

test('events that have no tenant go to the platform ledger, which is refused when there is nowhere to keep it', async () => {
  const f = await fixture();
  const scope = platformScope();
  const unknown = { ...entry(1), type: 'identity.credential.unknown', actor: { kind: 'system', id: 'edge' } as const };
  assert.equal((await f.ledger.appendPlatform(scope, unknown)).sequence, 1);
  assert.deepEqual(f.platformLog.stream.events.map((event) => (event.data as unknown as LedgerRecord).ledger), [PLATFORM_LEDGER]);
  assert.equal(f.stream().last, 0, 'nothing reached a tenant');
  const lines: string[] = [];
  for await (const line of f.ledger.export(scope)) lines.push(line);
  assert.deepEqual(verifyLedgerExport(lines, { trustedKeys: f.keys, expectLedger: 'platform' }).findings, []);
  await rejectsWith(() => f.ledger.appendPlatform(f.shop as never, unknown), ErrorCodes.TENANT_SCOPE_VIOLATION);
  await rejectsWith(() => withTenant(tenant(SHOP), () => f.ledger.appendPlatform(scope, unknown)), ErrorCodes.TENANT_SCOPE_VIOLATION);
  const without = createTrust({ storage: f.storage, signer: f.signer });
  await rejectsWith(() => without.ledger.appendPlatform(scope, unknown), ErrorCodes.UNAVAILABLE);
});

test('an export belongs to the tenant it was started for, whoever reads it', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 2);
  await appendEntries(f, f.hotel, 1);
  const stream = withTenant(tenant(SHOP), () => f.ledger.export(f.shop));
  const lines: string[] = [];
  await withTenant(tenant(HOTEL), async () => {
    for await (const line of stream) lines.push(line);
  });
  assert.deepEqual(recordsOf(lines).map((record) => record.ledger), ['tenant/demo-shop', 'tenant/demo-shop', 'tenant/demo-shop']);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: f.keys, expectLedger: 'tenant/demo-shop' }).ok, true);
});

test('reading takes a bounded page', async () => {
  const f = await fixture();
  await appendEntries(f, f.shop, 5);
  assert.deepEqual((await f.ledger.read(f.shop, { afterSequence: 2, limit: 2 })).records.map((record) => record.sequence), [3, 4]);
  await rejectsWith(() => f.ledger.read(f.shop, { limit: 0 }), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.read(f.shop, { limit: 1001 }), ErrorCodes.VALIDATION_FAILED);
});

test('an export covers what another node wrote after this node last looked', async () => {
  const a = await fixture();
  const b = await fixture({ storage: a.storage, clock: a.clock, signer: a.signer });
  await appendEntries(a, a.shop, 1);
  await a.ledger.checkpoint(a.shop);
  await appendEntries(b, a.shop, 2, 5);
  const lines = await exportText(a, a.shop);
  assert.deepEqual(recordsOf(lines).map((record) => record.kind), ['entry', 'checkpoint', 'entry', 'entry', 'checkpoint']);
  assert.equal(verifyLedgerExport(lines, { trustedKeys: a.keys }).ok, true);
});

test('what is recorded for the id the platform reserves for itself goes to the platform\'s one ledger, and to no second chain', async () => {
  const f = await fixture({ platformTenant: 'demo-platform' });
  const reserved = tenantScope('demo-platform');
  await f.ledger.appendPlatform(platformScope(), entry(1));
  await f.ledger.append(reserved, entry(2));
  assert.deepEqual((await f.ledger.read(platformScope())).records.map(({ ledger, sequence }) => [ledger, sequence]), (await f.ledger.read(reserved)).records.map(({ ledger, sequence }) => [ledger, sequence]));
  assert.equal((await f.ledger.read(reserved)).records.length, 2);
  assert.equal((await f.ledger.verify(reserved)).ok, true);
  assert.equal(f.stream('demo-platform').events.length, 0);
});
