import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, canonicalJson, cryptoRegistry, type Receipt, type ReceiptBody, type TenantId } from '@ameen/kernel';
import { RECEIPT_INDEX, recordDigest, verifyLedgerExport, type LedgerRecord } from '../src/index.js';
import { DAY, HOTEL, SHOP, START, appendEntries, executedReceipt, exportText, fixture, interleave, recordsOf, rejectsWith, secondNode } from './helpers.js';

test('a receipt is signed over the time of signing and the canonical JSON of its body, stored on the tenant ledger and found by its id', async () => {
  const f = await fixture();
  const body = executedReceipt('rcp-1');
  const receipt = await f.ledger.writeReceipt(f.shop, body);
  const { signature, ...signed } = receipt;
  assert.deepEqual(signed, body);
  const keys = f.keys.map((key) => cryptoRegistry.importPublicKey(key as never)) as never;
  // The signature names the time it was made at, and that time is signed in front of the body (decision 0118).
  const { signedAt } = signature as { signedAt?: string };
  assert.equal(signedAt, new Date(START).toISOString());
  const signedText = `ameen.signed-at-v1\n${signedAt}\n${canonicalJson(body)}`;
  if (signature.alg === 'composite-v1') cryptoRegistry.verifyComposite(signature, signedText, keys, { require: ['ed25519'] });
  else cryptoRegistry.verify(signature, signedText, keys);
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

test('a receipt for another tenant, an unknown stage, a signed body, or a used id with other content is refused, and nothing is stored', async () => {
  const f = await fixture();
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1', HOTEL)), ErrorCodes.TENANT_SCOPE_VIOLATION);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), stage: 'later' } as never), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), schemaVersion: 2 } as never), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), id: '' }), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), signature: { alg: 'ed25519', kid: 'x', value: 'AA' } } as never), ErrorCodes.VALIDATION_FAILED);
  assert.equal(f.stream().last, 0);
  const first = await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), sessionId: 'sess-2' }), ErrorCodes.CONFLICT, 'the id stands for other content');
  assert.deepEqual(await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), first, 'the same content again is the stored receipt');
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

test('a receipt has exactly the fields its stage has: raw arguments, a missing argument digest or a decision that did not happen are refused', async () => {
  const f = await fixture();
  const good = executedReceipt('rcp-1') as unknown as Record<string, unknown>;
  const without = (key: string): Record<string, unknown> => Object.fromEntries(Object.entries(good).filter(([name]) => name !== key));
  const refused: Record<string, Record<string, unknown>> = {
    'raw arguments beside the digest': { ...good, arguments: { card: '4111111111111111' } },
    'raw arguments in place of the digest': { ...without('argumentHash'), arguments: { card: '4111111111111111' } },
    'no argument digest': without('argumentHash'),
    'a digest that is not one': { ...good, argumentHash: '{"card":"4111111111111111"}' },
    'the result itself': { ...good, result: { balance: 12 } },
    'a field inside the action': { ...good, action: { ...(good['action'] as object), arguments: { card: '4111111111111111' } } },
    'a field inside the decision': { ...good, policy: { ...(good['policy'] as object), input: { card: '4111111111111111' } } },
    'a field inside the actor': { ...good, actor: { kind: 'agent', id: 'orders-agent', email: 'someone@example.test' } },
    'no execution although it ran': without('execution'),
    'no decision although it ran': without('policy'),
    'a confirm decision without its confirmation': without('confirmation'),
    'an error code on a success': { ...good, errorCode: 'internal' },
    'an outcome the stage does not have': { ...good, outcome: 'declined' },
    'a refusal before policy that carries a decision': { ...without('execution'), stage: 'validation', outcome: 'refused', errorCode: 'validation_failed', resultHash: undefined, confirmation: undefined },
    'a refusal with an invented error code': { ...without('execution'), stage: 'policy', outcome: 'refused', errorCode: 'made_up', resultHash: undefined, confirmation: undefined },
  };
  for (const [name, body] of Object.entries(refused)) {
    await rejectsWith(() => f.ledger.writeReceipt(f.shop, body as never), ErrorCodes.VALIDATION_FAILED, name);
  }
  assert.equal(f.stream().last, 0, 'nothing was signed or stored');
  assert.doesNotMatch(JSON.stringify([...f.storage.partition(SHOP).kv.values()]), /4111111111111111/);
  // A property that is present and undefined is absent, as it is once stored.
  await f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-1'), idempotencyKey: undefined } as never);
  assert.equal(f.stream().last, 1);
});

test('an id is written once: a write that was rejected after the record was stored, a retry, and two writers at once leave one receipt', async () => {
  // The index cannot be written after the record is stored: the write is still good, and a repeat changes nothing.
  const f = await fixture();
  let sets = 0;
  f.storage.intercept = (call) => {
    if (call === 'kv.set' && (sets += 1) === 2) throw new Error('the key-value store is down');
  };
  const first = await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  f.storage.intercept = undefined;
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'rcp-1'), first, 'found without its index entry being complete');
  assert.deepEqual(await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), first);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => [record.kind, record.body['id']]), [['receipt', 'rcp-1']]);

  // The append is rejected: the caller repeats, and there is one receipt.
  const g = await fixture();
  g.storage.failNext = { call: 'events.append', error: new Error('the database is down') };
  await assert.rejects(g.ledger.writeReceipt(g.shop, executedReceipt('rcp-1')), /database is down/);
  assert.equal(await g.ledger.getReceipt(g.shop, 'rcp-1'), undefined, 'a write that was rejected before the record was stored left no receipt');
  const written = await g.ledger.writeReceipt(g.shop, executedReceipt('rcp-1'));
  assert.deepEqual(await g.ledger.getReceipt(g.shop, 'rcp-1'), written);
  assert.equal(g.stream().last, 1);

  // The other process writes the same receipt just before this one's append: this one finds it and writes nothing.
  const k = await fixture();
  const peer = await secondNode(k);
  let theirs: unknown;
  const ran = interleave(k.storage, 1, async () => void (theirs = await peer.ledger.writeReceipt(k.shop, executedReceipt('rcp-1'))), 'events.append');
  const mine = await k.ledger.writeReceipt(k.shop, executedReceipt('rcp-1'));
  assert.ok(ran());
  assert.deepEqual(mine, theirs);
  assert.equal(k.stream().last, 1);

  // Two processes write the same receipt at once, other records in between.
  const h = await fixture();
  const other = await secondNode(h);
  await appendEntries(h, h.shop, 2);
  const results = await Promise.all([h.ledger.writeReceipt(h.shop, executedReceipt('rcp-1')), other.ledger.writeReceipt(h.shop, executedReceipt('rcp-1')), appendEntries(other, h.shop, 3, 3)]);
  assert.deepEqual(results[0], results[1], 'both callers hold the one receipt that is stored');
  assert.equal((await h.ledger.read(h.shop)).records.filter((record) => record.kind === 'receipt').length, 1);
  assert.deepEqual((await h.ledger.verify(h.shop)).findings, []);
});

test('a stored receipt that was changed is not handed out, and nothing is deleted: the lookup fails with an integrity error', async () => {
  const reported: string[] = [];
  const f = await fixture({ onIntegrityFailure: (ledger) => void reported.push(ledger) });
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1'));
  const index = () => f.storage.partition(SHOP).kv.get(`${RECEIPT_INDEX}\u0000rcp-1`);
  const before = structuredClone(index());
  const stored = f.stream().events[0] as unknown as { data: LedgerRecord };
  const genuine = structuredClone(stored.data);

  // The outcome changed in place.
  stored.data = { ...genuine, body: { ...genuine.body, outcome: 'failed' } };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'changed');
  // Changed and hashed again: only the signature and the digest kept beside the id can tell.
  const changed = { ...genuine, body: { ...genuine.body, outcome: 'failed' } };
  stored.data = { ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'changed and hashed again');
  // Another record put in its place.
  stored.data = { ...genuine, kind: 'entry' };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'replaced');
  // The receipt untouched, the record around it changed: when it was written.
  stored.data = { ...genuine, recordedAt: '2020-01-01T00:00:00.000Z' };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'the record around it changed');
  // A receipt with the same id that the same key signed for another tenant, hashed into this ledger.
  const foreign = await f.ledger.writeReceipt(f.hotel, { ...executedReceipt('rcp-1', HOTEL), sessionId: 'sess-other' });
  const swapped = { ...genuine, body: foreign as never };
  stored.data = { ...swapped, hash: recordDigest(cryptoRegistry, 'sha-256', swapped) };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'another signed receipt in its place');
  assert.deepEqual(index(), before, 'the index entry is evidence and stays');
  assert.equal(reported.length, 5);

  // Whoever can change the record can change the digest kept beside the id as well. Then the hash tells, and if the
  // record was hashed again too, the signature does.
  const entry = index() as unknown as { value: { body: unknown } };
  entry.value.body = cryptoRegistry.hash('sha-256', canonicalJson(Object.fromEntries(Object.entries(changed.body).filter(([key]) => key !== 'signature'))));
  stored.data = { ...genuine, body: changed.body };
  await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'record and digest changed');
  stored.data = { ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) };
  const unsigned = await rejectsWith(() => f.ledger.getReceipt(f.shop, 'rcp-1'), ErrorCodes.INTEGRITY_FAILED, 'record, hash and digest changed');
  assert.match(unsigned.message, /not validly signed/);
  f.storage.partition(SHOP).kv.set(`${RECEIPT_INDEX}\u0000rcp-1`, structuredClone(before) as never);

  stored.data = genuine;
  assert.equal((await f.ledger.getReceipt(f.shop, 'rcp-1'))?.id, 'rcp-1');
});

test('when a purge removes a receipt, its index entry goes with it and the id is free again', async () => {
  const f = await fixture();
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-old'));
  f.clock.advance(10 * DAY);
  await f.ledger.writeReceipt(f.shop, executedReceipt('rcp-new'));
  await f.ledger.purge(f.shop, { before: new Date(START + DAY).toISOString() });
  const { kv } = f.storage.partition(SHOP);
  assert.equal(kv.has(`${RECEIPT_INDEX}\u0000rcp-old`), false, 'no index entry points at a record that is gone');
  assert.equal(kv.has(`${RECEIPT_INDEX}\u0000rcp-new`), true);
  assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-old'), undefined);
  assert.equal((await f.ledger.getReceipt(f.shop, 'rcp-new'))?.id, 'rcp-new');
  const reused = await f.ledger.writeReceipt(f.shop, { ...executedReceipt('rcp-old'), sessionId: 'sess-9' });
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'rcp-old'), reused);
});

const asked = (id: string, requestedActionId: string): ReceiptBody => {
  const at = new Date(START).toISOString();
  return {
    id,
    schemaVersion: 1,
    tenantId: SHOP as TenantId,
    actor: { kind: 'external_agent', id: '' },
    sessionId: 'sess-1',
    turnId: 'turn-1',
    timings: { requestedAt: at, recordedAt: at, durationMs: 1 },
    stage: 'resolution',
    outcome: 'refused',
    errorCode: ErrorCodes.NOT_FOUND,
    requestedActionId,
    argumentHash: cryptoRegistry.hash('sha-256', '{}'),
  };
};

test('a receipt is never refused for the form of a text: empty, long or not well-formed, what was asked for is on record', async () => {
  const f = await fixture();
  const marker = (text: string): string => `ameen.text-digest-v1:sha-256:${cryptoRegistry.hash('sha-256', JSON.stringify(text)).value}:${text.length}`;
  const looksReplaced = 'ameen.text-digest-v1:whatever';
  // What a caller from outside can send as the id of an action, and what the receipt then states.
  const cases: readonly (readonly [sent: string, stored: string])[] = [
    ['', ''],
    ['\ud800', '\ud800'],
    ['a'.repeat(513), 'a'.repeat(513)],
    ['a'.repeat(1024), 'a'.repeat(1024)],
    ['a'.repeat(1025), marker('a'.repeat(1025))],
    ['\udfff'.repeat(70_000), marker('\udfff'.repeat(70_000))],
    [looksReplaced, marker(looksReplaced)],
  ];
  for (const [n, [sent, stored]] of cases.entries()) {
    const receipt = await f.ledger.writeReceipt(f.shop, asked(`rcp-${n}`, sent));
    assert.equal(receipt.requestedActionId, stored, `case ${n}`);
    assert.deepEqual(await f.ledger.getReceipt(f.shop, `rcp-${n}`), receipt, `case ${n}`);
    // The same request again is the same receipt, replaced text or not.
    assert.deepEqual(await f.ledger.writeReceipt(f.shop, asked(`rcp-${n}`, sent)), receipt, `case ${n}`);
  }
  // An action that ran, with a long explanation from policy: it has its receipt.
  const ran = executedReceipt('rcp-ran') as ReceiptBody & { policy: { reasons: { message: string }[] } };
  (ran.policy.reasons[0] as { message: string }).message = 'm'.repeat(600);
  assert.equal((await f.ledger.writeReceipt(f.shop, ran)).policy?.reasons[0].message, 'm'.repeat(600));
  assert.equal((await f.ledger.read(f.shop)).records.length, cases.length + 1);
  // What is stored verifies where it is and as an export, line for line.
  assert.deepEqual((await f.ledger.verify(f.shop)).findings, []);
  const lines = await exportText(f, f.shop);
  assert.deepEqual(verifyLedgerExport(lines.join('\n'), { trustedKeys: f.keys }).findings, []);
  assert.ok(lines.every((line) => line.length < 10_000), 'no line carries a long text: a signature is the longest part');
  // The structure is still checked: a text is a text, an actor is of a known kind.
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, asked('rcp-x', 7 as never)), ErrorCodes.VALIDATION_FAILED);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, { ...asked('rcp-x', 'a'), actor: { kind: 'robot' as never, id: 'x' } }), ErrorCodes.VALIDATION_FAILED);
});

test('an id that was claimed by a write that stored nothing is free for other content after a while, and never when a receipt is stored under it', async () => {
  const f = await fixture();
  f.storage.failNext = { call: 'events.append', error: new Error('the database is away') };
  await assert.rejects(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')));
  // The same action reported again, with the timings of the new attempt.
  const again = { ...executedReceipt('rcp-1'), timings: { requestedAt: new Date(START).toISOString(), recordedAt: new Date(START + 5).toISOString(), durationMs: 5 } } as ReceiptBody;
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, again), ErrorCodes.CONFLICT, 'at once: the first write may still be under way');
  f.clock.advance(15 * 60_000 - 1);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, again), ErrorCodes.CONFLICT, 'just before the claim is taken as abandoned');
  f.clock.advance(1);
  const receipt = await f.ledger.writeReceipt(f.shop, again);
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'rcp-1'), receipt);
  assert.equal(receipt.timings.durationMs, 5);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.kind), ['receipt']);

  // A stored receipt keeps its id for good.
  f.clock.advance(30 * DAY);
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), ErrorCodes.CONFLICT);
  // So does one whose record is stored although its index entry never learned where.
  const g = await fixture();
  g.storage.intercept = (call) => {
    if (call === 'kv.set' && g.stream().last === 1) g.storage.failNext = { call, error: new Error('the database is away') };
  };
  const first = await g.ledger.writeReceipt(g.shop, executedReceipt('rcp-2'));
  g.storage.intercept = undefined;
  g.clock.advance(30 * DAY);
  await rejectsWith(() => g.ledger.writeReceipt(g.shop, { ...executedReceipt('rcp-2'), sessionId: 'sess-2' }), ErrorCodes.CONFLICT);
  assert.deepEqual(await g.ledger.getReceipt(g.shop, 'rcp-2'), first);
});

test('a write that held its claim for long finds out that the id went to another content, and stores nothing', async () => {
  const f = await fixture();
  const other = await secondNode(f);
  const slow = executedReceipt('rcp-1');
  const quick = { ...executedReceipt('rcp-1'), sessionId: 'sess-2' } as ReceiptBody;
  // The first write claims the id and then stalls, before it appends, for longer than a claim is honoured.
  const stalled = interleave(f.storage, 1, async () => {
    f.clock.advance(15 * 60_000);
    await other.ledger.writeReceipt(f.shop, quick);
  }, 'events.append');
  // It only gets as far as the append when the signer is quick; here it is the append that is held up.
  const outcome = await f.ledger.writeReceipt(f.shop, slow).then(() => 'stored', (error: unknown) => (error as { code?: string }).code);
  assert.equal(stalled(), true);
  assert.equal(outcome, ErrorCodes.CONFLICT);
  assert.deepEqual((await f.ledger.read(f.shop)).records.map((record) => record.body['sessionId']), ['sess-2']);
  assert.equal((await f.ledger.getReceipt(f.shop, 'rcp-1'))?.sessionId, 'sess-2');
});

test('the id of a receipt is never replaced: one that looks like a replaced text is refused, and nothing is stored under a name it cannot be found by', async () => {
  const f = await fixture();
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('ameen.text-digest-v1:rcp-1')), ErrorCodes.VALIDATION_FAILED);
  assert.deepEqual([f.stream().events.length, f.storage.partition(SHOP).kv.size], [0, 0]);
  // An id that only contains the marker is an id like any other, and is found again.
  const receipt = await f.ledger.writeReceipt(f.shop, executedReceipt('rcp:ameen.text-digest-v1:1'));
  assert.equal(receipt.id, 'rcp:ameen.text-digest-v1:1');
  assert.deepEqual(await f.ledger.getReceipt(f.shop, receipt.id), receipt);
});

test('a write whose claim grew old before it appended checks the claim again: when another content took the id and stored nothing yet, it stores nothing either', async () => {
  const f = await fixture();
  const other = await secondNode(f);
  const quick = { ...executedReceipt('rcp-1'), sessionId: 'sess-2' } as ReceiptBody;
  // The first write has claimed the id and is reading the end of the ledger when it stalls for longer than a claim is honoured.
  const stalled = interleave(f.storage, 2, async () => {
    f.clock.advance(15 * 60_000);
    // The other content takes the id over, and its own append fails: the index names it, the ledger holds nothing.
    f.storage.failNext = { call: 'events.append', error: new Error('the database is away') };
    await assert.rejects(() => other.ledger.writeReceipt(f.shop, quick));
  }, 'kv.get');
  await rejectsWith(() => f.ledger.writeReceipt(f.shop, executedReceipt('rcp-1')), ErrorCodes.CONFLICT);
  assert.equal(stalled(), true);
  assert.equal(f.stream().events.length, 0, 'no receipt was stored under an id that names other content');
  assert.equal(await f.ledger.getReceipt(f.shop, 'rcp-1'), undefined);
});
