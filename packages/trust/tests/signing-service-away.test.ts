/**
 * A signing service that refuses, hangs, or begins to use a key this node has not heard of: none of
 * it reads as damage of a ledger, a service that hangs is not waited for by every caller, and a
 * key id that somebody made up costs one question and not one each time it is read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, createManualClock, cryptoRegistry, type JsonObject } from '@ameen/kernel';
import { createServiceSigner, recordDigest, verifyLedgerExport, type LedgerRecord } from '../src/index.js';
import { START, appendEntries, entry, executedReceipt, exportText, fixture, rejectsWith } from './helpers.js';
import { standIn } from './signing-stand-in.js';

const iso = (ms: number): string => new Date(ms).toISOString();

test('whatever a signing service refuses its keys with, it is away and no ledger is damaged: a receipt and a whole ledger that are read then are not reported', async () => {
  for (const refusal of [ErrorCodes.CREDENTIAL_MISSING, ErrorCodes.FORBIDDEN, ErrorCodes.CONFLICT, ErrorCodes.INTEGRITY_FAILED, ErrorCodes.SIGNATURE_INVALID] as const) {
    const { service, state } = standIn();
    const clock = createManualClock(START);
    const reported: string[] = [];
    const signer = createServiceSigner(service, { timeoutMs: 40, clock });
    const f = await fixture({ signer, clock, checkpointEvery: 2, onIntegrityFailure: (ledger) => void reported.push(ledger) });
    await appendEntries(f, f.shop, 2);
    await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
    Object.assign(state, { fault: 'forbids', refusal });
    clock.advance(31_000);
    const read = await rejectsWith(f.ledger.getReceipt(f.shop, 'r-1'), ErrorCodes.UNAVAILABLE, refusal);
    assert.match(read.message, /the signing service failed when asked for its keys/);
    await rejectsWith(f.ledger.verify(f.shop), ErrorCodes.UNAVAILABLE, refusal);
    await rejectsWith(signer.sign('a statement'), ErrorCodes.UNAVAILABLE, refusal);
    await rejectsWith(f.ledger.writeReceipt(f.shop, executedReceipt('r-2')), ErrorCodes.UNAVAILABLE, refusal);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(reported, [], refusal);
    state.fault = 'none';
    assert.ok(await f.ledger.getReceipt(f.shop, 'r-1'), refusal);
    assert.deepEqual((await f.ledger.verify(f.shop)).findings, [], refusal);
  }
});

test('a signing service that hangs is waited for once and then left alone for a while, twice as long each time: the callers in between are told at once, and no ledger waits for it at every record', async () => {
  const { service, state } = standIn();
  const clock = createManualClock(START);
  const failures: unknown[] = [];
  const signer = createServiceSigner(service, { timeoutMs: 50, clock });
  const f = await fixture({ signer, clock, checkpointEvery: 2, maxUnsigned: 24, onCheckpointFailure: (_ledger, error) => void failures.push(error) });
  await appendEntries(f, f.shop, 2);
  const before = state.signed;
  state.fault = 'slow';
  const began = performance.now();
  // Twenty records, each with a checkpoint that is due: one of them waits for the service, the others do not.
  await appendEntries(f, f.shop, 20, 3);
  assert.equal(state.signed - before, 1, 'the service was asked once');
  assert.ok(performance.now() - began < 20 * 50 * 0.5, `twenty records took ${Math.round(performance.now() - began)} ms`);
  assert.equal(failures.length, 19, 'and every missed checkpoint is told: one is due with each record but the first');
  const told = await rejectsWith(signer.sign('a statement'), ErrorCodes.UNAVAILABLE);
  assert.equal(told.message, `signer: the signing service did not answer at ${iso(START)} and is not asked again before ${iso(START + 50)}; nothing is signed and nothing is checked until it does`);
  // After that time it is asked again, by one caller, and left alone for twice as long when it still hangs.
  clock.advance(50);
  await rejectsWith(signer.sign('a statement'), ErrorCodes.UNAVAILABLE);
  assert.equal(state.signed - before, 2);
  clock.advance(99);
  await rejectsWith(signer.sign('a statement'), ErrorCodes.UNAVAILABLE);
  assert.equal(state.signed - before, 2, 'not asked within twice the time');
  clock.advance(1);
  await rejectsWith(signer.sign('a statement'), ErrorCodes.UNAVAILABLE);
  assert.equal(state.signed - before, 3);
  // The limit of records without a checkpoint is what it was: the ledger stops there, without waiting.
  clock.advance(1);
  await appendEntries(f, f.shop, 4, 23);
  const refused = await rejectsWith(f.ledger.append(f.shop, entry(27)), ErrorCodes.UNAVAILABLE);
  assert.match(refused.message, /the ledger holds 24 records that no checkpoint signs for, the limit is 24, and a checkpoint cannot be written/);
  assert.equal(state.signed - before, 3);
  // When it answers again, the next question after the pause is answered and nothing is held back any longer.
  state.fault = 'none';
  clock.advance(60_000);
  await f.ledger.append(f.shop, entry(27));
  await f.ledger.append(f.shop, entry(28));
  assert.ok(state.signed - before >= 4);
  const stored = await f.ledger.verify(f.shop);
  assert.deepEqual([stored.findings, stored.lastSequence > stored.checkpointedThrough], [[], true]);
  assert.equal(verifyLedgerExport(await exportText(f, f.shop), { trustedKeys: await signer.publicKeys() }).ok, true);
});

test('a pause is never longer than a minute, and a service that answers ends it', async () => {
  const { service, state } = standIn();
  const clock = createManualClock(START);
  const signer = createServiceSigner(service, { timeoutMs: 20_000, clock });
  await signer.sign('a statement');
  // A wait of its own, so that the test does not take the twenty seconds: the stand-in for a timer is the option itself.
  const quick = createServiceSigner(service, { timeoutMs: 30, clock });
  state.fault = 'slow';
  let pause = 30;
  for (let round = 0; round < 14; round += 1) {
    const asked = state.asked + state.signed;
    await rejectsWith(quick.sign('a statement'), ErrorCodes.UNAVAILABLE);
    assert.equal(state.asked + state.signed, asked + 1, `round ${round}: asked once`);
    clock.advance(pause - 1);
    await rejectsWith(quick.sign('a statement'), ErrorCodes.UNAVAILABLE);
    assert.equal(state.asked + state.signed, asked + 1, `round ${round}: left alone for ${pause} ms`);
    clock.advance(1);
    pause = Math.min(60_000, pause * 2);
  }
  assert.equal(pause, 60_000);
  state.fault = 'none';
  assert.ok(await quick.sign('a statement'));
  state.fault = 'slow';
  clock.advance(31_000);
  await rejectsWith(quick.sign('a statement'), ErrorCodes.UNAVAILABLE);
  clock.advance(30);
  const asked = state.asked + state.signed;
  await rejectsWith(quick.sign('a statement'), ErrorCodes.UNAVAILABLE);
  assert.equal(state.asked + state.signed, asked + 1, 'after an answer the pause begins short again');
});

test('a key the service begins to use at once is no damage on a node that has the list of before: it asks for the list again, for a receipt and for a whole ledger', async () => {
  const { service, state, renew } = standIn();
  const clock = createManualClock(START);
  const reported: string[] = [];
  const old = await fixture({ signer: createServiceSigner(service, { clock }), clock, checkpointEvery: 2, onIntegrityFailure: (ledger) => void reported.push(ledger) });
  await appendEntries(old, old.shop, 2);
  assert.equal(state.asked, 1);
  // The service changes its key now. Another node asks it for the first time and signs with the new one.
  await renew('svc-2');
  clock.advance(1_000);
  const fresh = await fixture({ signer: createServiceSigner(service, { clock }), storage: old.storage, clock, checkpointEvery: 2 });
  const receipt = await fresh.ledger.writeReceipt(fresh.shop, executedReceipt('r-new'));
  assert.match(JSON.stringify(receipt.signature), /svc-2/);
  await fresh.ledger.append(fresh.shop, entry(3));
  assert.equal(state.asked, 2);
  // The first node has the list of a second ago, which does not name the key.
  assert.deepEqual(await old.ledger.getReceipt(old.shop, 'r-new'), receipt);
  assert.equal(state.asked, 3, 'one more question');
  // A third node with the list of before reads the whole ledger: the same.
  const third = await fixture({ signer: createServiceSigner(service, { clock }), storage: old.storage, clock, checkpointEvery: 2 });
  assert.deepEqual((await third.ledger.verify(third.shop)).findings, []);
  await renew('svc-3');
  clock.advance(1_000);
  const newest = await fixture({ signer: createServiceSigner(service, { clock }), storage: old.storage, clock, checkpointEvery: 2 });
  await appendEntries(newest, newest.shop, 2, 4);
  const asked = state.asked;
  const whole = await third.ledger.verify(third.shop);
  assert.deepEqual([whole.ok, whole.findings], [true, []]);
  assert.equal(state.asked, asked + 1, 'the list was asked for once more, and the ledger read again with it');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reported, []);
  // Two who meet a new key at the same moment share the one question, and both are given the new list.
  await renew('svc-4');
  // More than an eighth of the time a list is kept after the last such question: see the test of made-up ids.
  clock.advance(4_000);
  const [named, before] = [[{ alg: 'ed25519', kid: 'svc-4' }], state.asked];
  const lists = await Promise.all([old.signer.publicKeys(named), old.signer.publicKeys(named)]);
  assert.deepEqual(lists.map((list) => list.some(({ alg, kid }) => alg === 'ed25519' && kid === 'svc-4')), [true, true]);
  assert.equal(state.asked, before + 1);
});

test('a key id that nobody has costs one question, not one each time it is read; many of them cost one question in each eighth of the time a list is kept, and a key that is new is known after that', async () => {
  const { service, state, renew } = standIn();
  const clock = createManualClock(START);
  const signer = createServiceSigner(service, { clock });
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  // Somebody who can write to the database gives a checkpoint a key id of their own.
  const stream = f.stream();
  const forged = stream.events.find((event) => (event.data as { kind?: string }).kind === 'checkpoint');
  assert.ok(forged);
  const record = forged.data as unknown as LedgerRecord;
  const renamed = JSON.parse(JSON.stringify(record.body['signature']).replaceAll('svc-1', 'made-up')) as JsonObject;
  const changed = { ...record, body: { ...record.body, signature: renamed } };
  (forged as { data: unknown }).data = { ...changed, hash: recordDigest(cryptoRegistry, 'sha-256', changed) };
  const asked = state.asked;
  for (let n = 0; n < 5; n += 1) assert.equal((await f.ledger.verify(f.shop)).ok, false);
  assert.equal(state.asked, asked + 1);
  // One signature with many ids of that kind, and more of them at the same moment: no further question now.
  await signer.publicKeys(Array.from({ length: 9 }, (_, n) => ({ alg: 'ed25519', kid: `made-up-${n}` })));
  for (let n = 9; n < 40; n += 1) await signer.publicKeys([{ alg: 'ed25519', kid: `made-up-${n}` }]);
  assert.equal(state.asked, asked + 1);
  // The service begins to use a key while they come. Within an eighth of the 30 seconds it is not asked for; after that it is, whatever came before.
  await renew('svc-2');
  clock.advance(3_000);
  const named = [{ alg: 'ed25519', kid: 'svc-2' }];
  assert.equal((await signer.publicKeys(named)).some(({ kid }) => kid === 'svc-2'), false);
  clock.advance(750);
  for (let n = 40; n < 50; n += 1) await signer.publicKeys([{ alg: 'ed25519', kid: `made-up-${n}` }]);
  assert.equal(state.asked, asked + 2, 'one question for all of them');
  assert.equal((await signer.publicKeys(named)).some(({ kid }) => kid === 'svc-2'), true, 'and its answer names the new key');
  // Many ids over the whole time a list is kept: one question in each eighth of it, and no more.
  const before = state.asked;
  for (let second = 0; second < 30; second += 1) {
    clock.advance(1_000);
    for (let n = 0; n < 5; n += 1) await signer.publicKeys([{ alg: 'ed25519', kid: `other-${second}-${n}` }]);
  }
  assert.ok(state.asked - before <= 9, `${state.asked - before} questions in 30 seconds`);
  // A key that is on the list is never a reason to ask.
  const bounded = state.asked;
  await signer.publicKeys([{ alg: 'ed25519', kid: 'svc-2' }]);
  assert.equal(state.asked, bounded);
  assert.ok(await signer.sign('a statement'));
  // And an id that was asked for is not asked for again when the pace would allow a question.
  await signer.publicKeys([{ alg: 'ed25519', kid: 'once' }]);
  clock.advance(4_000);
  await signer.publicKeys([{ alg: 'ed25519', kid: 'once' }]);
  const once = state.asked;
  clock.advance(4_000);
  await signer.publicKeys([{ alg: 'ed25519', kid: 'once' }]);
  assert.equal(state.asked, once);
});

test('a made-up key id while the service is away stops nothing: the list this node has stays, it signs with it and checks with it', async () => {
  const { service, state } = standIn();
  const clock = createManualClock(START);
  const signer = createServiceSigner(service, { clock });
  const f = await fixture({ signer, clock, checkpointEvery: 2 });
  await appendEntries(f, f.shop, 2);
  const receipt = await f.ledger.writeReceipt(f.shop, executedReceipt('r-1'));
  state.fault = 'away';
  clock.advance(1_000);
  // Whether that key exists cannot be said while the service is away; the list of before is still there for everything else.
  await rejectsWith(signer.publicKeys([{ alg: 'ed25519', kid: 'made-up' }]), ErrorCodes.UNAVAILABLE);
  assert.ok((await signer.publicKeys()).some(({ kid }) => kid === 'svc-1'), 'the list of before is given');
  assert.deepEqual(await f.ledger.getReceipt(f.shop, 'r-1'), receipt);
  assert.equal((await f.ledger.verify(f.shop)).ok, true);
  // Signing itself needs the service, which is away; what is asked here is that the keys were not lost.
  state.fault = 'none';
  await f.ledger.append(f.shop, entry(3));
  await f.ledger.append(f.shop, entry(4));
  assert.equal((await f.ledger.verify(f.shop)).ok, true);
});

test('a key the service begins to use just before it goes away is no damage on a node with the list of before: what names it is unavailable, what names keys the node knows is checked, and it is asked for again', async () => {
  const { service, state, renew } = standIn();
  const clock = createManualClock(START);
  const reported: string[] = [];
  const old = await fixture({ signer: createServiceSigner(service, { clock }), clock, checkpointEvery: 2, onIntegrityFailure: (ledger) => void reported.push(ledger) });
  await appendEntries(old, old.shop, 2);
  const known = await old.ledger.writeReceipt(old.shop, executedReceipt('r-old'));
  await renew('svc-2');
  clock.advance(1_000);
  const fresh = await fixture({ signer: createServiceSigner(service, { clock }), storage: old.storage, clock, checkpointEvery: 2 });
  const receipt = await fresh.ledger.writeReceipt(fresh.shop, executedReceipt('r-new'));
  await fresh.ledger.append(fresh.shop, entry(3));
  state.fault = 'away';
  // Twice, a second apart: also the answer that is given without asking the service again says that it is away.
  for (const wait of [0, 1_000, 1_000]) {
    clock.advance(wait);
    const whole = await rejectsWith(old.ledger.verify(old.shop), ErrorCodes.UNAVAILABLE, `after ${wait} ms`);
    assert.match(whole.message, /the signing service (failed when asked for its keys|did not answer when it was asked for a key that is not on the list this node has)/);
    await rejectsWith(old.ledger.getReceipt(old.shop, 'r-new'), ErrorCodes.UNAVAILABLE, `after ${wait} ms`);
    assert.deepEqual(await old.ledger.getReceipt(old.shop, 'r-old'), known, 'a receipt under a key the node knows is checked and given out');
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reported, [], 'nothing was reported as damage');
  // The service is back: after the pace of such questions the key is asked for and known.
  state.fault = 'none';
  clock.advance(4_000);
  assert.deepEqual(await old.ledger.getReceipt(old.shop, 'r-new'), receipt);
  assert.deepEqual([(await old.ledger.verify(old.shop)).ok, reported], [true, []]);
  // A key id that nobody has is still what it was, once the service said so: a finding, and no question each time.
  const stream = old.stream();
  stream.events = stream.events.map((event) => ((event.data as unknown as LedgerRecord).kind === 'receipt' && JSON.stringify(event.data).includes('"r-old"') ? { ...event, data: JSON.parse(JSON.stringify(event.data).replaceAll('"kid":"svc-1"', '"kid":"made-up"')) as JsonObject } : event));
  clock.advance(4_000);
  const found = await old.ledger.verify(old.shop);
  assert.equal(found.ok, false);
  state.fault = 'away';
  clock.advance(1_000);
  assert.equal((await old.ledger.verify(old.shop)).ok, false, 'an id the service was asked for and does not have stays a finding while it is away');
});
