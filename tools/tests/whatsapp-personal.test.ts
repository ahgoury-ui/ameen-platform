/** Consent, the copy a person asks for, and erasure, for somebody who writes by WhatsApp. Decisions 0113 and 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, personKey, tenantScope } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import { watched, type Before } from './admin-helpers.js';
import { everything } from './personal-data-kit.js';
import { HOUR, SHOP, lines, said } from './whatsapp-kit.js';

const scope = tenantScope(SHOP);
const NUMBER = '971500000001';
/** What stays on purpose: the ledger and the marks of the erasure itself. */
const KEPT = /^(ledger|trust\.)/;

test('whoever has not agreed is asked first, with the tenant\'s own text; their message is answered after they agree, and not when they do not', async (t) => {
  const { simulator, write, press, server, ledger, lineOf } = await lines(t, { settings: { requiredConsent: ['service'] } });
  const { consent } = server.modules.trust;
  const actor = { kind: 'staff', id: 'demo-admin' } as const;
  await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use your orders to answer you.', ar: 'نستخدم طلباتك للرد عليك.' }, actor });
  await consent.activateVersion(scope, { purpose: 'service', version: '1', actor });
  const [yes, no] = [simulator.phone(NUMBER), simulator.phone('971500000002')];
  const question = await write(yes, 'what are your opening hours');
  assert.match(said(question), /^You are chatting with an automated assistant[\s\S]*We use your orders to answer you\.$/, 'the notice, then the consent');
  assert.deepEqual(question.at(-1)?.choices.map(({ title }) => title), ['I agree', 'I do not agree']);
  assert.equal((await ledger(SHOP, 'runtime.turn.completed')).length, 0);
  const answer = await press(yes, 'I agree');
  assert.equal(answer.length, 1, 'the message that waited is answered');
  assert.doesNotMatch(said(answer), /automated assistant|We use your orders/);
  assert.equal((await consent.check(scope, { subjectId: await lineOf(NUMBER), purpose: 'service' })).granted, true);
  assert.match(said(await write(no, 'مرحبا')), /نستخدم طلباتك للرد عليك\./);
  assert.match(said(await press(no, 'لا أوافق')), /لم توافق/);
  assert.equal((await consent.check(scope, { subjectId: await lineOf('971500000002'), purpose: 'service' })).granted, false);
});

test('a number leads staff to the person; the copy has what is held, and an erasure leaves nothing, by the line and by the customer who signed in on it', async (t) => {
  let raw: StoreAdapter | undefined;
  const world = await lines(t, { wrapStore: (store) => (raw = store) });
  const { simulator, write, enter, lineOf, ok, later } = world;
  const phone = simulator.phone(NUMBER, 'AE.the-person');
  const other = simulator.phone('971500000002');
  await write(phone, 'hello');
  await write(other, 'hello');
  const line = await lineOf(NUMBER);
  assert.equal(await lineOf('+971 50 000 0001'), line);
  const fulfil = async (subjectId: string, type: string): Promise<any> => {
    const { request } = await ok(SHOP, 'demo-privacy', '/data-requests', { body: { subjectId, type, channel: 'web' } });
    return ok(SHOP, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} });
  };
  const copyOf = async (subjectId: string): Promise<any[]> => (await fulfil(subjectId, 'access')).data?.whatsapp ?? [];
  const store = { raw: (raw as unknown as StoreAdapter).storage };
  const left = async (...names: readonly string[]): Promise<string[]> => [...await everything(store, scope)].filter(([place, text]) => !KEPT.test(place) && names.some((name) => text.includes(name))).map(([place]) => place);
  const copy = await fulfil(line, 'access');
  assert.match(JSON.stringify(copy), new RegExp(NUMBER), 'their own number is theirs to have');
  await fulfil(line, 'erasure');
  assert.deepEqual(await left(line, line.slice(-44), NUMBER, personKey(cryptoRegistry, scope, line)), []);
  assert.ok((await left((await lineOf('971500000002')).slice(-44))).length > 0, 'nobody else is touched');

  await later(HOUR);
  await enter(phone, 'cust-1');
  assert.doesNotMatch(JSON.stringify(await copyOf('cust-1')), new RegExp(NUMBER), 'who signed in on a telephone is not told whose it is');
  await fulfil('cust-1', 'erasure');
  assert.deepEqual(await left('"cust-1"', line.slice(-44), NUMBER, personKey(cryptoRegistry, scope, 'cust-1')), []);
  // Whoever writes again is somebody new, and is told again what they talk to.
  assert.match(said(await write(phone, 'hello')), /automated assistant/);
});

test('an erasure at any moment of a message is not undone by it', { timeout: 10 * 60_000 }, async (t) => {
  let [raw, run]: [StoreAdapter | undefined, Before | undefined] = [undefined, undefined];
  const between = watched((call, args) => (call === 'tenants.list' ? { instead: { items: [] } } : run?.(call, args)));
  const world = await lines(t, { wrapStore: (store) => between((raw = store)) });
  const { simulator, quiet, lineOf, server } = world;
  const { requests } = server.modules.trust;
  const actor = { kind: 'staff' as const, id: 'demo-privacy' };
  let moments = 0;
  for (let at = 1; ; at += 1) {
    const number = `9715000${String(at).padStart(5, '0')}`;
    const phone = simulator.phone(number, `AE.person-${at}`);
    await phone.say('hello');
    await quiet();
    const line = await lineOf(number);
    let [seen, busy] = [0, false];
    let erasing: Promise<unknown> | undefined;
    run = async (call, args) => {
      if (busy || !/^kv\.(set|put|delete)$/.test(call) || !/^server\.whatsapp/.test(String(args[1])) || (seen += 1) !== at) return;
      busy = true;
      erasing = requests.open(scope, { subjectId: line, type: 'erasure', channel: 'web', actor }).then(({ id }) => requests.fulfil(scope, id, { actor }));
      await erasing;
      busy = false;
    };
    const { status } = await phone.say('cancel order DS-20417');
    assert.ok(status === 200 || status === 503, String(status));
    await quiet();
    run = undefined;
    await erasing;
    if (seen < at) break;
    moments += 1;
    const left: string[] = [...await everything({ raw: (raw as unknown as StoreAdapter).storage }, scope)].filter(([place, text]) => !KEPT.test(place) && [line.slice(-44), number, personKey(cryptoRegistry, scope, line)].some((name) => text.includes(name))).map(([place]) => place);
    assert.deepEqual(left, [], `an erasure before write ${at}`);
  }
  t.diagnostic(`${moments} moments`);
  assert.ok(moments > 8, String(moments));
});
