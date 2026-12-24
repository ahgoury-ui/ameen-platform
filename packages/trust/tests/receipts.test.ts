import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, canonicalJson, cryptoRegistry, type Receipt, type ReceiptBody, type TenantId } from '@ameen/kernel';
import { recordDigest, verifyLedgerExport, type LedgerRecord } from '../src/index.js';
import { HOTEL, appendEntries, executedReceipt, exportText, fixture, recordsOf, rejectsWith } from './helpers.js';

test('a receipt is signed over the canonical JSON of its body, stored on the tenant ledger and found by its id', async () => {
  const f = await fixture();
  const body = executedReceipt('rcp-1');
  const receipt = await f.ledger.writeReceipt(f.shop, body);
  const { signature, ...signed } = receipt;
  assert.deepEqual(signed, body);
  const keys = f.keys.map((key) => cryptoRegistry.importPublicKey(key as never)) as never;
  if (signature.alg === 'composite-v1') cryptoRegistry.verifyComposite(signature, canonicalJson(body), keys, { require: ['ed25519'] });
  else cryptoRegistry.verify(signature, canonicalJson(body), keys);
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'rcp-1'), receipt);
  const { records } = await f.ledger.read(f.shop);
  assert.deepEqual(records.map((record) => [record.kind, record.body]), [['receipt', receipt]]);
  assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-none'), undefined);
  assert.equal(await f.ledger.getReceipt(f.hotel, 'rcp-1'), undefined, 'another tenant does not see it');
});

/** Every part the work package names, as a path into the receipt and a value an attacker might put there. */
const PARTS: Readonly<Record<string, [path: string[], forged: unknown]>> = {
  actor: [['actor', 'id'], 'someone-else'],
  tenant: [['tenantId'], HOTEL],
  action: [['action', 'id'], 'orders.refund'],
  'argument hash': [['argumentHash', 'value'], 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  'policy version': [['policy', 'version'], 'rules-13'],
  decision: [['policy', 'effect'], 'allow'],
  'confirmation proof': [['confirmation', 'confirmedBy', 'id'], 'cust-8'],
  'executor target': [['execution', 'target'], 'orders-api/refund'],
  'result hash': [['resultHash', 'value'], 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
  timings: [['timings', 'durationMs'], 1],
  outcome: [['outcome'], 'failed'],
};

test('the receipt states every part the plan names, and the signature covers each of them', async () => {
  const f = await fixture();
  const receipt = (await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'))) as Receipt & Record<string, unknown>;
  const lines = await exportText(f, f.shop);
  const [stored, checkpoint] = recordsOf(lines) as [LedgerRecord, LedgerRecord];
  assert.equal(verifyLedgerExport(lines, { trustedKeys: f.keys }).ok, true);
  for (const [part, [path, forged]] of Object.entries(PARTS)) {
    let present: unknown = receipt;
    for (const key of path) present = (present as Record<string, unknown>)[key];
    assert.notEqual(present, undefined, `${part} is on the receipt`);
    // Changed, and the record hashed again, so that only the receipt's own signature can tell.
    const body = structuredClone(stored.body) as Record<string, unknown>;
    let holder = body;
    for (const key of path.slice(0, -1)) holder = holder[key] as Record<string, unknown>;
    holder[path.at(-1) as string] = forged;
    const changed = { ...stored, body: body as never };
    const rehashed = { ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) };
    const result = verifyLedgerExport([lines[0] as string, JSON.stringify(rehashed), JSON.stringify(checkpoint)], { trustedKeys: f.keys });
    assert.ok(result.findings.some((finding) => finding.code === 'receipt_invalid' && finding.sequence === 1), `${part} is covered by the signature`);
  }
});

test('a receipt for another tenant, an unknown stage, a signed body or a used id is refused, and nothing is stored', async () => {
  const f = await fixture();
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1', HOTEL)), ErrorCodes.TENANT_SCOPE_VIOLATION);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), stage: 'later' } as never), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), schemaVersion: 2 } as never), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), id: '' }), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), signature: { alg: 'ed25519', kid: 'x', value: 'AA' } } as never), ErrorCodes.VALIDATION_FAILED);
  assert.equal(f.stream().last, 0);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), ErrorCodes.CONFLICT);
  assert.equal(f.stream().last, 1);
});

test('a receipt that cannot be signed is not written: without a signature there is no evidence', async () => {
  const good = await fixture();
  const f = await fixture({ signer: { sign: () => Promise.reject(new Error('no key')), publicKeys: () => good.signer.publicKeys() } });
  await assert.rejects(f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), /no key/);
  assert.equal(f.stream().last, 0);
  assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-1'), undefined);
});

test('a refusal that never reached policy has a receipt too, without a decision it did not have', async () => {
  const f = await fixture();
  const at = '2026-12-24T08:00:00.000Z';
  const body: ReceiptBody = {
    id: 'rcp-2',
    schemaVersion: 1,
    tenantId: 'demo-shop' as TenantId,
    actor: { kind: 'customer', id: 'cust-7' },
    sessionId: 's',
    turnId: 't',
    timings: { requestedAt: at, recordedAt: at, durationMs: 3 },
    requestedActionId: 'orders.unknown',
    argumentHash: cryptoRegistry.hash('sha-256', '{}'),
    stage: 'resolution',
    outcome: 'refused',
    errorCode: 'not_found',
  };
  const receipt = await f.ledger.writeReceipt(f.shop, body);
  assert.equal('policy' in receipt, false);
  await appendEntries(f, f.shop, 1);
  assert.equal(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: f.keys }).receipts, 1);
});
