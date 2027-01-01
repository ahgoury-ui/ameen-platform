/** What comes in from the provider of WhatsApp: who is believed, that a message is one turn whatever happens to its notice, and what is said to what cannot be read. Decision 0124. */
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { createWhatsAppSimulator } from '../lib/whatsapp-simulator.mjs';
import { watched } from './admin-helpers.js';
import { HOUR, NUMBER_ID, PROVIDER, SECRETS, SHOP, WEBHOOK, lines, said } from './whatsapp-kit.js';

const HOTEL = 'demo-hotel';
const NUMBER = '971500000001';
const text = (body: string, id = 'wamid.X', at = Date.now()): object => ({ messages: [{ id, from: NUMBER, timestamp: String(Math.floor(at / 1000)), type: 'text', text: { body } }] });

test('the provider is given its challenge back for the word of this tenant alone, and a tenant without the channel is like a host of nobody', async (t) => {
  const { call, page, ledger } = await lines(t, { tenants: [SHOP, HOTEL] });
  const query = (word: string): string => `${WEBHOOK}?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${word}`;
  const good = await page(query(SECRETS['demo-shop_WORD']));
  assert.deepEqual([good.status, good.text, good.headers['content-type']], [200, '1158201444', 'text/plain; charset=utf-8']);
  assert.equal((await page(query('another-word'))).status, 403);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.request.refused')).map(({ data }) => data['reason']), ['webhook_word']);
  assert.deepEqual([(await call(HOTEL, query('x'))).status, (await call('nobody', query('x'))).status], [404, 404]);
  assert.equal((await page(WEBHOOK, { method: 'PUT', body: '{}' })).status, 405);
});

test('without the signature of its very bytes nothing is read, kept or answered, and it is recorded; an address that goes on is not listened to for a while', async (t) => {
  const { simulator, page, quiet, server, ledger, sent } = await lines(t);
  const phone = simulator.phone(NUMBER);
  phone.lastWroteAt = Date.now();
  const { body, headers } = simulator.notice(text('hello'));
  const other = createWhatsAppSimulator({ appSecret: 'the-secret-of-somebody', accessToken: 'x', numberId: NUMBER_ID, deliver: async () => ({ status: 200 }) }).notice(text('hello'));
  const wrong = [{ body, headers: {} }, { body: body.replace('hello', 'jello'), headers }, { body, headers: other.headers }, { body, headers: { ...headers, 'x-hub-signature-256': 'sha256=' } }];
  for (const one of wrong) assert.equal((await page(WEBHOOK, { method: 'POST', ...one })).status, 401);
  await quiet();
  const { kv } = server.modules.store.storage;
  assert.deepEqual([(await kv.list(tenantScope(SHOP), 'server.whatsapp.people', {})).items, sent], [[], []]);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.request.refused')).map(({ data }) => data['reason']), wrong.map(() => 'signature'));
  const large = connect(server.address.port, server.address.host);
  large.write(`POST ${WEBHOOK} HTTP/1.1\r\nhost: ${SHOP}.localhost\r\nconnection: close\r\ncontent-length: ${3 * 1024 * 1024 + 1}\r\n\r\n`);
  let refusal = '';
  for await (const part of large) refusal += String(part);
  assert.match(refusal, /^HTTP\/1\.1 413 /, 'refused by its size, before any of it came');
  // The very same bytes with their signature are taken.
  assert.deepEqual([(await page(WEBHOOK, { method: 'POST', body, headers })).status, (await quiet(), phone.received.length)], [200, 1]);
  for (let n = wrong.length; n < 20; n += 1) await page(WEBHOOK, { method: 'POST', body, headers: {} });
  assert.equal((await page(WEBHOOK, { method: 'POST', body, headers: {} })).status, 429);
});

test('a tenant without the channel answers as a host of nobody does: before anything of a body is read, word for word, and an address that goes on is not listened to', async (t) => {
  const { server, ledger } = await lines(t, { off: true });
  /** Only the head of a request with a large body. The answer has to come without the rest. */
  const ask = async (host: string, method = 'POST'): Promise<string> => {
    const one = connect(server.address.port, server.address.host);
    one.write(`${method} ${WEBHOOK} HTTP/1.1\r\nhost: ${host}.localhost\r\nconnection: close\r\n${method === 'POST' ? `content-length: ${3 * 1024 * 1024}\r\n` : ''}\r\n`);
    let answer = '';
    for await (const part of one.setTimeout(5000, () => one.destroy(new Error('it waits for the body')))) answer += String(part);
    return answer.replace(/"requestId":"[^"]*"/, '').replace(/^date: .*\r\n/im, '');
  };
  for (const method of ['POST', 'GET']) {
    const nobody = await ask('nobody-is-here', method);
    assert.match(nobody, /^HTTP\/1\.1 404 [\s\S]*tenant_missing/);
    assert.equal(await ask(SHOP, method), nobody);
  }
  assert.deepEqual(await ledger(SHOP, 'whatsapp.request.refused'), []);
  // Four are counted already, for whichever host.
  for (let n = 4; n < 60; n += 1) assert.match(await ask(SHOP), /^HTTP\/1\.1 404 /);
  const over = await ask(SHOP);
  assert.match(over, /^HTTP\/1\.1 429 /);
  assert.equal(await ask('nobody-is-here'), over);
});

test('a message for a number that is not the tenant\'s is refused by itself and recorded; the rest of the notice is answered', async (t) => {
  const { simulator, page, quiet, ledger } = await lines(t);
  const [mine, theirs] = [simulator.phone(NUMBER), simulator.phone('971500000002')];
  mine.lastWroteAt = theirs.lastWroteAt = Date.now();
  const [own, foreign] = [JSON.parse(simulator.notice(text('hello')).body), JSON.parse(simulator.notice({ messages: [{ id: 'wamid.Y', from: '971500000002', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'hello' } }] }, '999').body)];
  const both = JSON.stringify({ ...own, entry: [...foreign.entry, ...own.entry] });
  const { createHmac } = await import('node:crypto');
  const signature = `sha256=${createHmac('sha256', SECRETS['demo-shop_APP_SECRET']).update(both).digest('hex')}`;
  assert.equal((await page(WEBHOOK, { method: 'POST', body: both, headers: { 'x-hub-signature-256': signature } })).status, 200);
  await quiet();
  assert.deepEqual([mine.received.length, theirs.received.length], [1, 0]);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.request.refused')).map(({ data }) => [data['reason'], data['count']]), [['number_of_another', 1]]);
});

test('one message is one turn: at the same moment, again later, and after a day; one that comes late is a turn of its own', async (t) => {
  const { simulator, quiet, ledger, later, now } = await lines(t);
  const phone = simulator.phone(NUMBER);
  const turns = async (): Promise<number> => (await ledger(SHOP, 'runtime.turn.completed')).length;
  const at = now();
  const all = await Promise.all([1, 2, 3, 4].map(() => phone.say('hello', { id: 'wamid.ONE', at })));
  assert.deepEqual(all.map(({ status }) => status), [200, 200, 200, 200]);
  await quiet();
  assert.deepEqual([await turns(), phone.received.length], [1, 1]);
  await phone.say('hello', { id: 'wamid.ONE', at });
  await quiet();
  await later(30 * HOUR);
  await phone.say('hello', { id: 'wamid.ONE', at });
  await quiet();
  assert.deepEqual([await turns(), phone.received.length], [1, 1]);
  // Out of order: the second comes first.
  const then = now();
  await phone.say('what are your opening hours', { id: 'wamid.THREE', at: then + 5000 });
  await quiet();
  await phone.say('hello', { id: 'wamid.TWO', at: then });
  await quiet();
  assert.equal(await turns(), 3);
  // Too old to be answered at all: the provider would take nothing.
  await phone.say('hello', { id: 'wamid.OLD', at: now() - 25 * HOUR });
  await quiet();
  assert.equal(await turns(), 3);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.message.not_answered')).map(({ data }) => data['reason']), ['too_late']);
});

test('what the store did not take is not said to be taken: the provider hears 503 and sends it again, and it is answered once', async (t) => {
  let broken = false;
  const { simulator, quiet, ledger } = await lines(t, { wrapStore: watched((call, args) => {
    if (broken && call === 'jobs.enqueue' && args[1]?.queue === 'server.whatsapp.lines') throw Object.assign(new Error('down'), {});
  }) });
  const phone = simulator.phone(NUMBER);
  const at = Date.now();
  broken = true;
  assert.ok((await phone.say('hello', { id: 'wamid.ONE', at })).status >= 500);
  assert.equal(phone.received.length, 0);
  broken = false;
  // It is kept already, and only its job is missing.
  assert.equal((await phone.say('hello', { id: 'wamid.ONE', at })).status, 200);
  await quiet();
  assert.deepEqual([(await ledger(SHOP, 'runtime.turn.completed')).length, phone.received.length], [1, 1]);
});

test('pictures, sound and places are answered in words, once, and nothing is fetched; a sign on a message is no message; Arabic is answered in Arabic', async (t) => {
  const { simulator, write, quiet, sent, ledger, later } = await lines(t);
  const phone = simulator.phone(NUMBER);
  for (const type of ['image', 'audio', 'location']) await phone.send({ type, [type]: { id: 'media-1', caption: 'cancel order DS-20417' } });
  await quiet();
  assert.equal(phone.received.length, 1);
  assert.match(phone.last?.text ?? '', /^You are chatting with an automated assistant[\s\S]*I can read text only\. What you sent was not opened/, 'the notice comes first, also before a fixed sentence');
  await phone.send({ type: 'reaction', reaction: { message_id: phone.last?.id, emoji: '\u{1f44d}' } });
  await quiet();
  assert.equal(phone.received.length, 1);
  assert.match(said(await write(phone, 'مرحبا')), /[\u0600-\u06ff]{3}/);
  await later(60_000);
  await phone.send({ type: 'sticker', sticker: { id: 'media-2' } });
  await quiet();
  assert.match(phone.last?.text ?? '', /^يمكنني قراءة النصوص فقط/);
  assert.ok(sent.every(({ url }) => url === `${PROVIDER}/${NUMBER_ID}/messages`));
  assert.equal((await ledger(SHOP, 'runtime.turn.completed')).length, 1);
});

test('the number, and the ids of the provider that hold it, stand in no record, no line of the log and no key of the store', async (t) => {
  const { simulator, write, press, enter, server, log, page } = await lines(t);
  const phone = simulator.phone(NUMBER, 'AE.the-id-of-a-person');
  await enter(phone, 'cust-1');
  await write(phone, 'cancel order DS-20417');
  await press(phone, 'Confirm');
  simulator.next({ do: 'refuse', status: 400, code: 131026 });
  await write(phone, 'hello');
  await page(WEBHOOK, { method: 'POST', body: simulator.notice(text('x')).body, headers: {} });
  await server.modules.refusals.settled();
  const scope = tenantScope(SHOP);
  const records = JSON.stringify((await server.modules.trust.ledger.read(scope, { limit: 1000 })).records);
  const kept: string[] = [];
  for (const name of ['settings', 'people', 'numbers', 'linked', 'inbox', 'seen', 'busy', 'sent', 'signins']) for (const { key } of (await server.modules.store.storage.kv.list(scope, name === 'settings' ? 'server.whatsapp' : `server.whatsapp.${name}`, { limit: 500 })).items) kept.push(key);
  assert.ok(kept.length > 5);
  const ids = Buffer.from(`${NUMBER}:`).toString('base64').slice(0, 12);
  for (const [where, all] of [['ledger', records], ['log', JSON.stringify(log)], ['keys', kept.join()]] as const) for (const secret of [NUMBER, NUMBER.slice(3), 'the-id-of-a-person', ids, 'Name Of A Profile', ...Object.values(SECRETS)]) assert.ok(!all.includes(secret), `${secret} in the ${where}`);
  assert.match(records, /line:whatsapp:[a-h]{44}/);
});

test('one line may write so much a minute and no more; the others are answered', async (t) => {
  // The clock stands still, so that no minute ends between the first and the last.
  const at = Date.now();
  const { simulator, quiet, ledger } = await lines(t, { server: { clock: { now: () => at } } });
  const [loud, calm] = [simulator.phone(NUMBER), simulator.phone('971500000002')];
  for (let from = 0; from < 65; from += 13) await Promise.all(Array.from({ length: 13 }, () => loud.send({ type: 'reaction', reaction: { emoji: 'x' } })));
  await Promise.all(Array.from({ length: 5 }, () => loud.send({ type: 'sticker' })));
  await calm.say('hello');
  await quiet();
  assert.equal(calm.received.length, 1);
  assert.equal(loud.received.length, 1, 'signs are not counted');
  for (let from = 0; from < 60; from += 12) await Promise.all(Array.from({ length: 12 }, () => loud.send({ type: 'sticker' })));
  await quiet();
  assert.ok((await ledger(SHOP, 'whatsapp.request.refused')).some(({ data }) => data['reason'] === 'line_over_limit'));
});
