/** Security events reach the SIEM of their tenant at least once, in order and nobody else's, whatever stops in between. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { platformScope, tenantScope, type StoragePort } from '@ameen/kernel';
import { SqliteStore } from '@ameen/store';
import { ADDRESS, HOTEL, SHOP, STAFF, START, bench, by, settingsOf, type Bench } from './security-export-kit.js';

const KEY = 'identity.api_key.issued';
const SECOND = 1000;
/** Lets a write of the place fail, as when the process ends right after the receiver answered. */
const dyingAfterSend = (storage: StoragePort): StoragePort => ({ ...storage, kv: { ...storage.kv, get: storage.kv.get.bind(storage.kv), delete: () => Promise.reject(new Error('gone')), set: (scope, namespace, key, ...rest) => (key === 'state' ? Promise.reject(new Error('gone')) : storage.kv.set(scope, namespace, key, ...rest)) } as StoragePort['kv'] });
const inOrder = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);

test('events from the setting on arrive in order, as lines of JSON, with the secret the reference names', async () => {
  const b = bench();
  const node = b.node('a');
  await b.add(SHOP, KEY);
  assert.equal(await node.delivery.deliver(SHOP), 'off', 'nothing was set');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  await b.add(SHOP, 'orders.rule.changed');
  await b.add(SHOP, KEY);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual(b.got.map(({ url, authorization, contentType, events }) => [url, authorization, contentType, events.map(({ metadata }) => metadata.event_code)]), [[ADDRESS, 'Bearer shop-secret', 'application/x-ndjson', ['security.export.configured', KEY]]]);
  const view = await node.view(SHOP);
  assert.deepEqual([view.on, view.delivery.status, view.delivery.through, view.settings], [true, 'delivering', 4, settingsOf('demo-shop')]);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.equal(b.got.length, 1, 'nothing is sent twice when nothing stopped');
});

test('a process that stops after any request goes on in the next one, without a gap', async () => {
  const b = bench();
  await b.node('a').set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  const recorded = [1];
  // More than one page of the ledger, with the checkpoints that stand between the entries.
  for (let n = 0; n < 599; n += 1) recorded.push(await b.add(SHOP, KEY));
  let stopped = false;
  b.answer = () => void (stopped = true);
  // Each process sends one request and is told to stop.
  for (let n = 1; b.numbers().length < 600; n += 1) {
    stopped = false;
    assert.equal(await b.node(`n-${n}`).delivery.deliver(SHOP, () => stopped), 'more');
    assert.equal(b.got.length, n);
  }
  assert.deepEqual(b.numbers(), recorded);
});

test('one that ends between the answer and the note of it sends the same again, with the same ids', async () => {
  const b = bench();
  await b.node('a').set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  await b.add(SHOP, KEY);
  await assert.rejects(b.node('dying', dyingAfterSend(b.store.storage)).delivery.deliver(SHOP), /gone/);
  assert.deepEqual(b.numbers(), [1, 2]);
  assert.equal(await b.node('next').delivery.deliver(SHOP), 'busy', 'the claim of the one that ended still stands');
  b.clock.advance(91 * SECOND);
  await b.add(SHOP, KEY);
  assert.equal(await b.node('next').delivery.deliver(SHOP), 'done');
  assert.deepEqual(b.numbers(), [1, 2, 1, 2, 3]);
  const [first, second] = b.got;
  assert.deepEqual(second?.events.slice(0, 2), first?.events, 'a receiver knows them again by metadata.uid');
});

test('of two workers one sends, and of a claim that ran out both send rather than neither', async () => {
  const b = bench();
  const [one, two] = [b.node('one'), b.node('two')];
  await one.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  const recorded = [1];
  for (let n = 0; n < 250; n += 1) recorded.push(await b.add(SHOP, KEY));
  const ended = await Promise.all([one.delivery.deliver(SHOP), two.delivery.deliver(SHOP)]);
  assert.deepEqual(ended.sort(), ['busy', 'done']);
  assert.deepEqual(b.numbers(), recorded);

  // The first hangs in a request until its claim is over and the second has done the work.
  recorded.push(await b.add(SHOP, KEY));
  let free = (): void => undefined;
  const held = new Promise<void>((resolve) => (free = resolve));
  let waiting = true;
  b.answer = () => (waiting ? ((waiting = false), held) : undefined);
  const slow = one.delivery.deliver(SHOP);
  while (waiting) await new Promise((resolve) => setImmediate(resolve));
  b.clock.advance(91 * SECOND);
  assert.equal(await two.delivery.deliver(SHOP), 'done');
  recorded.push(await b.add(SHOP, KEY));
  free();
  assert.equal(await slow, 'busy', 'it notices that another went on, and does not move the place back');
  assert.equal(await two.delivery.deliver(SHOP), 'done');
  assert.deepEqual([...new Set(b.numbers())], recorded);
  assert.equal((await two.view(SHOP)).delivery.through, recorded.at(-1));
});

test('while the receiver fails it is tried again with growing pauses, in smaller parts, and nothing is lost', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  for (let n = 0; n < 30; n += 1) await b.add(SHOP, KEY);
  const sizes: number[] = [];
  let status = 503;
  b.answer = (_request, { events }) => (sizes.push(events.length), { status });
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  const { delivery } = await node.view(SHOP);
  assert.deepEqual([delivery.status, delivery.failure, delivery.failingSince, delivery.nextAt, delivery.through], ['failing', 'answered_503', new Date(START).toISOString(), new Date(START + 2 * SECOND).toISOString(), undefined]);
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.equal(sizes.length, 1, 'it is left alone until then');
  const waits: number[] = [];
  for (let n = 0; n < 10; n += 1) {
    const { nextAt = '' } = (await node.view(SHOP)).delivery;
    waits.push((Date.parse(nextAt) - b.clock.now()) / SECOND);
    b.clock.set(Date.parse(nextAt));
    assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  }
  assert.deepEqual(waits, [2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
  assert.deepEqual(sizes, [31, ...Array.from({ length: 10 }, () => 10)]);
  status = 200;
  b.clock.advance(300 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual(b.numbers(), inOrder(1, 31));
  const healed = (await node.view(SHOP)).delivery;
  assert.deepEqual([healed.status, healed.failingSince, healed.failure], ['delivering', undefined, undefined]);
});

test('a secret that was changed is read again after the receiver refused the old one', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  b.answer = ({ headers }) => ({ status: headers['authorization'] === 'Bearer new-secret' ? 200 : 401 });
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.equal((await node.view(SHOP)).delivery.failure, 'answered_401');
  b.environment['demo-shop_SIEM'] = 'new-secret';
  b.clock.advance(10 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  b.environment['demo-shop_SIEM'] = undefined;
  await b.add(SHOP, KEY);
  b.clock.advance(3600 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.equal(b.got.length, 1, 'without a secret nothing is sent');
});

test('each tenant goes to its own receiver with its own secret, and one that hangs or fails holds up no other', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, { ...settingsOf('demo-shop'), url: 'https://93.184.215.14/shop' }, { ...by, replaces: 0 });
  await node.set(HOTEL, { ...settingsOf('demo-hotel'), url: 'https://93.184.215.15/hotel' }, { ...by, replaces: 0 });
  for (const scope of [SHOP, HOTEL, tenantScope('demo-bank')]) await b.add(scope, KEY);
  let free = (): void => undefined;
  const held = new Promise<void>((resolve) => (free = resolve));
  b.answer = ({ url }) => (url.endsWith('/shop') ? held : undefined);
  const hanging = node.delivery.deliver(SHOP);
  assert.equal(await node.delivery.deliver(HOTEL), 'done');
  assert.equal(await node.delivery.deliver(tenantScope('demo-bank')), 'off');
  // The ledger takes records all the while: nothing waits for a receiver.
  await b.add(SHOP, KEY);
  free();
  await hanging;
  for (const { url, authorization, events } of b.got) {
    const tenant = url.endsWith('/shop') ? 'demo-shop' : 'demo-hotel';
    assert.equal(authorization, `Bearer ${tenant.slice(5)}-secret`);
    assert.ok(events.every(({ metadata }) => metadata.tenant_uid === tenant && metadata.uid.startsWith(`${tenant}:`)));
  }
  assert.deepEqual(new Set(b.got.map(({ url }) => url)).size, 2);
});

test('only an https address outside and a reference of the tenant itself can be set, and a redirect is not followed', async () => {
  const b = bench();
  const node = b.node('a');
  const set = (value: object): Promise<void> => node.set(SHOP, { ...settingsOf('demo-shop'), ...value }, { ...by, replaces: 0 });
  for (const url of ['http://93.184.215.14/events', 'https://user:word@siem.example/events', 'https://siem.example/events?token=abc', 'https://siem.example/#x', 'ftp://siem.example', 'siem', 7]) await assert.rejects(set({ url }), { code: 'validation_failed' }, String(url));
  for (const credentialRef of ['env:demo-hotel_SIEM', 'env:PATH', 'shop-secret', '']) await assert.rejects(set({ credentialRef }), { code: 'validation_failed' }, credentialRef);
  for (const scheme of ['Bearer x', 'a\r\nb', '']) await assert.rejects(set({ scheme }), { code: 'validation_failed' });
  await assert.rejects(set({ more: 'x' }), { code: 'validation_failed' });
  assert.equal((await b.trust.ledger.read(SHOP)).records.length, 0);

  let version = 0;
  for (const [url, failure] of [['https://10.0.0.7/events', 'address_refused'], ['https://169.254.169.254/latest', 'address_refused'], ['https://[::1]/events', 'address_refused']] as const) {
    await node.set(SHOP, { ...settingsOf('demo-shop'), url }, { ...by, replaces: version });
    version = (await node.view(SHOP)).version;
    b.clock.advance(3600 * SECOND);
    assert.equal(await node.delivery.deliver(SHOP), 'waiting', url);
    assert.equal((await node.view(SHOP)).delivery.failure, failure, url);
  }
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: version });
  let asked = 0;
  b.answer = () => ((asked += 1), { status: 302, headers: { location: 'https://10.0.0.7/' } });
  b.clock.advance(3600 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.deepEqual([asked, b.got.length], [1, 0]);
});

test('a change that was asked for over another setting is refused, and the ledger names who set it', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  await assert.rejects(node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 }), { code: 'conflict' });
  const { records } = await b.trust.ledger.read(SHOP);
  assert.deepEqual(records.map(({ body }) => [body['type'], body['actor'], (body['data'] as any).changeId]), [['security.export.configured', STAFF, 'change-1']]);
  await assert.rejects(node.set(HOTEL, null, { ...by, replaces: 0 }), { code: 'conflict' }, 'what is off cannot be switched off');
});

test('switching it off is the last event that is sent, and switching it on again soon goes on without a gap', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  await b.add(SHOP, KEY);
  await node.set(SHOP, null, { ...by, replaces: (await node.view(SHOP)).version });
  await b.add(SHOP, KEY);
  assert.equal((await node.view(SHOP)).on, false);
  assert.equal(await node.delivery.deliver(SHOP), 'off');
  assert.deepEqual([b.numbers(), b.got.at(-1)?.events.at(-1).status_code], [[1, 2, 3], 'off']);

  // On, recorded, off and on again before any of it was sent.
  const version = async (): Promise<number> => (await b.store.storage.kv.get(SHOP, 'server.security_export', 'settings'))?.version ?? 0;
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: await version() });
  await b.add(SHOP, KEY);
  await node.set(SHOP, null, { ...by, replaces: await version() });
  await b.add(SHOP, KEY);
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: await version() });
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual(b.numbers(), [1, 2, 3, ...inOrder(5, 9)]);

  // An end that cannot be brought is given up after a day.
  b.answer = () => ({ status: 500 });
  await node.set(SHOP, null, { ...by, replaces: await version() });
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  b.clock.advance(25 * 3600 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'off');
});

test('an address that is replaced is told so, and the new one begins with that same record', async () => {
  const b = bench();
  const node = b.node('a');
  const to = (host: string): string => `https://93.184.215.${host}/events`;
  const move = async (host: string): Promise<void> => {
    b.clock.advance(SECOND);
    await node.set(SHOP, { ...settingsOf('demo-shop'), url: to(host) }, { ...by, replaces: (await node.view(SHOP)).version });
  };
  const gotAt = (host: string): number[] => b.got.filter(({ url }) => url === to(host)).flatMap(({ events }) => events.map(({ metadata }) => metadata.sequence as number));
  await move('20');
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  await b.add(SHOP, KEY);
  await move('21');
  await b.add(SHOP, KEY);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual([gotAt('20'), gotAt('21')], [[1, 2, 3], [3, 4]]);

  // One that takes nothing any more holds the new one up for a quarter of an hour, and then nothing is lost.
  b.answer = ({ url }) => ({ status: url === to('21') ? 500 : 200 });
  await b.add(SHOP, KEY);
  await move('22');
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.deepEqual(gotAt('22'), []);
  b.clock.advance(16 * 60 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual(gotAt('22'), [5, 6]);

  // An address that never took anything, such as a wrong one, is not waited for.
  await move('21');
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.equal((await node.view(SHOP)).delivery.deliveredAt, undefined, 'what the old one took is not said of the new one');
  await move('23');
  b.clock.advance(10 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual([gotAt('22'), gotAt('23')], [[5, 6, 7], [7, 8]]);

  // Moved and switched off before anything was sent: each hears its own end.
  await move('24');
  await node.set(SHOP, null, { ...by, replaces: (await node.view(SHOP)).version });
  assert.equal(await node.delivery.deliver(SHOP), 'off');
  assert.deepEqual([gotAt('23'), gotAt('24')], [[7, 8, 9], [9, 10]]);
});

test('a change of the address in the middle of a round, and two in a row, hold nothing up and leave nothing with an address that was never the watch', async () => {
  const b = bench();
  const node = b.node('a');
  const to = (host: string): string => `https://93.184.215.${host}/events`;
  const move = async (host: string): Promise<void> => {
    b.clock.advance(SECOND);
    await node.set(SHOP, { ...settingsOf('demo-shop'), url: to(host) }, { ...by, replaces: (await node.view(SHOP)).version });
  };
  const gotAt = (host: string): number[] => b.got.filter(({ url }) => url === to(host)).flatMap(({ events }) => events.map(({ metadata }) => metadata.sequence as number));
  await move('30');
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  await b.add(SHOP, KEY);
  let moved = false;
  b.answer = () => (moved ? undefined : ((moved = true), move('31')));
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  await b.add(SHOP, KEY);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual([gotAt('30'), gotAt('31')], [[1, 2, 3], [4]]);

  // The first takes nothing any more, and the second was a mistake: what the first missed goes to the third.
  b.answer = ({ url }) => ({ status: url === to('31') ? 500 : 200 });
  await b.add(SHOP, KEY);
  await move('32');
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  await move('33');
  b.clock.advance(16 * 60 * SECOND);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  assert.deepEqual([gotAt('32'), gotAt('33')], [[], [5, 6, 7]]);
});

test('entries that retention removed before they were sent are counted, and the receiver is told', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  await node.delivery.deliver(SHOP);
  for (let n = 0; n < 5; n += 1) await b.add(SHOP, KEY);
  b.clock.advance(48 * 3600 * SECOND);
  await b.add(SHOP, KEY);
  await b.trust.ledger.purge(SHOP, { before: new Date(b.clock.now() - SECOND).toISOString() });
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  const kept = (await b.trust.ledger.read(SHOP)).bounds.firstRetained;
  assert.ok(kept > 2, 'something was removed');
  assert.equal(node.lost(), kept - 2);
  assert.deepEqual(b.logged, ['security_export.gap']);
  const events = b.got.flatMap(({ events }) => events);
  assert.deepEqual([events.filter(({ metadata }) => metadata.event_code === 'security.export.gap').length, events.find(({ metadata }) => metadata.event_code === 'security.export.gap').status_code], [1, 'removed_by_retention']);
  assert.ok(events.some(({ metadata }) => metadata.sequence === 7), 'what was kept arrives');
});

test('after a lost end of the ledger two people went on from, what was written since is sent although its numbers were used before', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-export-'));
  const path = join(directory, 'store.db');
  const b: Bench = bench((clock) => new SqliteStore({ path, clock, durable: false }));
  await b.store.platform.migrate(platformScope());
  t.after(async () => {
    await b.store.platform.close(platformScope());
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  for (let n = 0; n < 11; n += 1) await b.add(SHOP, KEY);
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  const database = new DatabaseSync(path);
  database.exec("DELETE FROM events WHERE stream = 'trust.ledger' AND sequence > 8; UPDATE event_streams SET last_sequence = 8 WHERE stream = 'trust.ledger';");
  database.close();
  assert.equal(await node.delivery.deliver(SHOP), 'waiting');
  assert.equal((await node.view(SHOP)).delivery.failure, 'ledger_damaged', 'nothing is guessed');
  const { state } = await b.trust.ledger.damage(SHOP);
  await b.trust.ledger.recover(SHOP, { state, reason: 'the end is lost', approvedBy: ['staff:owner', 'staff:owner-2'] });
  for (let n = 0; n < 6; n += 1) await b.add(SHOP, KEY);
  b.clock.advance(60 * SECOND);
  const before = b.got.length;
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  const since = b.got.slice(before).flatMap(({ events }) => events);
  assert.equal(since[0].metadata.event_code, 'recovery');
  assert.deepEqual(since.slice(1).map(({ metadata }) => metadata.event_code), Array.from({ length: 6 }, () => KEY));
  const uids = b.got.flatMap(({ events }) => events.map(({ metadata }) => metadata.uid as string));
  assert.ok(new Set(b.numbers()).size < b.numbers().length, 'numbers came twice');
  assert.equal(new Set(uids).size, uids.length, 'a receiver that drops what it has seen drops none of them');
});
