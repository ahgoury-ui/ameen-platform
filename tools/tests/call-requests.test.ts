/** What comes in from the provider of the telephone line: who is believed, in which order that is found out, and what is written down of what is refused. Decision 0126. */
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { test } from 'node:test';
import { createCallSimulator, wrongIn } from '../lib/call-simulator.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { NOON, CALLER, NUMBER, SECRET, SHOP, callWorld, said, scope, type CallWorld } from './call-kit.js';

const HOTEL = 'demo-hotel';
const ANSWER = '/v1/calls/answer';
const reasons = async (world: CallWorld): Promise<unknown[]> => (await world.ledger(SHOP, 'call.request.refused')).map(({ data }) => data['reason']);
const incoming = (more: object = {}): string => JSON.stringify({ conversation_uuid: 'CON-11111111-1111', from: CALLER, to: NUMBER, ...more });
const post = (world: CallWorld, path: string, body: string, authorization?: string, host = `${SHOP}.localhost`): Promise<Answer> => send(world.server.address, host, path, { body, headers: { 'content-type': 'application/json', ...(authorization === undefined ? {} : { authorization }) } });

test('a tenant without calls is like a host of nobody, found out before a byte of the body is read, and an address that goes on is not listened to', async (t) => {
  const world = await callWorld(t, { tenants: [SHOP, HOTEL] });
  const sign = world.simulator.sign(incoming());
  const [off, nobody] = [await post(world, ANSWER, incoming(), sign, `${HOTEL}.localhost`), await post(world, ANSWER, incoming(), sign, 'nobody.localhost')];
  const seen = ({ status, json }: Answer): unknown => [status, json.error];
  assert.deepEqual(seen(off), seen(nobody));
  assert.equal(off.status, 404);
  /** Says that a large body comes, and never sends it: whoever waited for it would answer late. */
  const head = async (host: string, length: number): Promise<string> => {
    const socket = connect(world.server.address.port, world.server.address.host);
    socket.write(`POST ${ANSWER} HTTP/1.1\r\nhost: ${host}\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: ${length}\r\n\r\n`);
    let text = '';
    const slow = setTimeout(() => socket.destroy(), 3000);
    for await (const part of socket) text += String(part);
    clearTimeout(slow);
    return text;
  };
  assert.match(await head(`${HOTEL}.localhost`, 60_000), /^HTTP\/1\.1 404 /);
  assert.match(await head(`${SHOP}.localhost`, 65 * 1024), /^HTTP\/1\.1 413 /, 'refused by its size, before any of it came');
  let status = 404;
  for (let tries = 0; tries < 400 && status === 404; tries += 1) ({ status } = await post(world, ANSWER, incoming(), undefined, `${HOTEL}.localhost`));
  assert.equal(status, 429);
});

test('without the signature of its very bytes nothing is looked at, kept or answered, and it is on record; an address that goes on is refused without a record', async (t) => {
  const world = await callWorld(t);
  const body = incoming();
  const other = createCallSimulator({ secret: 'signing-secret-of-somebody', number: NUMBER, ask: async () => ({ status: 200, text: '[]' }) });
  const old = createCallSimulator({ secret: SECRET, number: NUMBER, ask: async () => ({ status: 200, text: '[]' }), now: () => Date.now() - 6 * 60_000 });
  const wrong: readonly (readonly [string, string | undefined, string?])[] = [['no_signature', undefined], ['signature', other.sign(body)], ['time', old.sign(body)], ['body', world.simulator.sign(body), body.replace(CALLER, '971500000008')], ['no_signature', 'Bearer a.b.c']];
  for (const [reason, authorization, changed = body] of wrong) assert.equal((await post(world, ANSWER, changed, authorization)).status, 401, reason);
  assert.deepEqual(await reasons(world), wrong.map(([reason]) => reason));
  for (const path of ['/v1/calls/step?n=1', '/v1/calls/event']) assert.equal((await post(world, path, body)).status, 401, path);
  assert.deepEqual((await world.server.modules.store.storage.kv.list(scope, 'server.calls', {})).items, []);
  assert.equal((await post(world, ANSWER, body, world.simulator.sign(body))).status, 200);
  for (let tries = wrong.length + 2; tries < 20; tries += 1) await post(world, ANSWER, body);
  const count = (await reasons(world)).length;
  assert.equal((await post(world, ANSWER, body, world.simulator.sign(body))).status, 429);
  assert.equal((await reasons(world)).length, count);
});

test('the signature comes before the number of the step, and whatever is refused before a good signature counts against the address, also a body that is too large', async (t) => {
  const world = await callWorld(t, { held: NOON });
  const body = incoming();
  for (const path of ['/v1/calls/step', '/v1/calls/step?n=x']) assert.equal((await post(world, path, body)).status, 401, path);
  assert.equal((await post(world, '/v1/calls/step', body, world.simulator.sign(body))).status, 400);
  assert.deepEqual(await reasons(world), ['no_signature', 'no_signature']);
  const large = 'x'.repeat(65 * 1024);
  for (let tries = 2; tries < 20; tries += 1) assert.equal((await post(world, ANSWER, large)).status, 413);
  assert.equal((await reasons(world)).at(-1), 'body_too_large');
  assert.equal((await post(world, ANSWER, body, world.simulator.sign(body))).status, 429);
  await world.later(60_000);
  assert.equal((await post(world, ANSWER, body, world.simulator.sign(body))).status, 200);
});

test('a call to a number that is not the tenant\'s is refused and recorded, and what says no call is not read', async (t) => {
  const world = await callWorld(t);
  const signed = (path: string, body: string): Promise<Answer> => post(world, path, body, world.simulator.sign(body));
  assert.equal((await signed(ANSWER, incoming({ to: '97145550199' }))).status, 403);
  assert.deepEqual(await reasons(world), ['number_of_another']);
  for (const body of ['{', '[]', incoming({ conversation_uuid: '../x' }), incoming({ to: 'sip:somebody' })]) assert.equal((await signed(ANSWER, body)).status, 400, body);
  assert.equal((await send(world.server.address, `${SHOP}.localhost`, ANSWER, { method: 'GET' })).status, 405);
  assert.equal((await signed('/v1/calls/event', JSON.stringify({ conversation_uuid: 'CON-of-nobody', status: 'completed' }))).status, 204);
});

test('the number of the caller, what they said and the secrets stand in no log, no record in clear, no key and no number that is counted', async (t) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1', { name: 'Name Of Somebody' });
  await call.say('cancel order DS-20417');
  await call.press('1');
  await post(world, ANSWER, incoming());
  await world.server.modules.refusals.settled();
  const { storage } = world.server.modules.store;
  const kept: string[] = [];
  for (const namespace of (await storage.holdings.list(scope, 'kv', { limit: 1000 })).items) for (const { key, value } of (await storage.kv.list(scope, namespace, { limit: 500 })).items) kept.push(`${namespace}/${key}=${JSON.stringify(value)}`);
  const ledger = JSON.stringify((await world.server.modules.trust.ledger.read(scope, { limit: 1000 })).records);
  assert.ok(kept.some((one) => one.startsWith('server.calls/')), 'the call is there');
  for (const [where, all] of [['store', kept.join('\n')], ['ledger', ledger], ['log', JSON.stringify(world.log)]] as const) for (const secret of [CALLER, CALLER.slice(3), SECRET, call.id]) assert.ok(!all.includes(secret), `${secret} in the ${where}`);
  assert.ok(!JSON.stringify(world.log).includes('DS-20417'));
  assert.match(ledger, /call:[A-Za-z0-9_-]{43}/, 'a call is named by a digest');
});

test('the stand-in for the provider refuses what the provider would not take', () => {
  const at = { eventUrl: ['https://shop.example/v1/calls/step?n=1'], eventMethod: 'POST' };
  const talk = { action: 'talk', text: 'Hello.', language: 'en-US', bargeIn: false };
  const listen = { action: 'input', type: ['dtmf', 'speech'], ...at, dtmf: { maxDigits: 20, timeOut: 3 }, speech: { language: 'en-US', endOnSilence: 1.5, startTimeout: 10, maxDuration: 60, saveAudio: false } };
  assert.equal(wrongIn([talk, listen, { action: 'notify', payload: {}, ...at }]), undefined);
  const wrong: Readonly<Record<string, unknown>> = {
    'no list': {}, 'an action nobody knows': [{ action: 'connect' }], 'nothing to say': [{ ...talk, text: ' ' }], 'too much to say': [{ ...talk, text: 'x'.repeat(1501) }], 'a language without a voice': [{ ...talk, language: 'xx' }], 'no word on interrupting': [{ ...talk, bargeIn: undefined }],
    'nothing listened to': [{ ...listen, type: [] }], 'no address': [{ ...listen, eventUrl: [] }], 'an address that is none': [{ ...listen, eventUrl: ['/v1/calls/step'] }], 'another method': [{ ...listen, eventMethod: undefined }], 'too many keys': [{ ...listen, dtmf: { maxDigits: 21, timeOut: 3 } }], 'too long for a key': [{ ...listen, dtmf: { maxDigits: 1, timeOut: 11 } }],
    'a language nobody hears': [{ ...listen, speech: { ...listen.speech, language: 'ar' } }], 'speech without its settings': [{ ...listen, speech: undefined }], 'settings without speech': [{ ...listen, type: ['dtmf'] }], 'silence out of range': [{ ...listen, speech: { ...listen.speech, endOnSilence: 0 } }], 'a start out of range': [{ ...listen, speech: { ...listen.speech, startTimeout: 0.5 } }], 'too long': [{ ...listen, speech: { ...listen.speech, maxDuration: 61 } }],
    'nothing to notify': [{ action: 'notify', ...at }],
  };
  for (const [what, script] of Object.entries(wrong)) assert.notEqual(wrongIn(script), undefined, what);
});

test('when nobody can be reached for a step the caller hears that it is not known, and the call ends', async (t) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  await call.say('cancel order DS-20417');
  world.simulator.ask = async () => ({ status: 503, text: '' });
  assert.match(said(await call.press('1')), /heard no answer to it, it is not known whether it was carried out/);
  assert.equal(call.ended, true);
});
