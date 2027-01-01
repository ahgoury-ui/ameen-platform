/** Who a caller is: nobody by their number, and a customer only by the digits the site shows them, for this call and for no longer than their sign-in there. Decision 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SecretValue, withTenant } from '@ameen/kernel';
import { demoStaff } from '../lib/demo.mjs';
import { watched } from './admin-helpers.js';
import { CALLER, SHOP, KEY_SECONDS, eachLine, said, scope } from './call-kit.js';

const lineTest = eachLine((name, run) => void test(name, run));

const MINUTE = 60_000;
const IN = /You are signed in for this call/;
const WRONG = /not the digits our site shows now/;
const OVER = /Nobody can sign in by digits in this call any more/;

lineTest('the digits are good for five minutes, once and in one call, and new ones void the old', async (t, callWorld) => {
  const world = await callWorld(t);
  const { open, digitsOf, later, keyIn } = world;
  const [old, fresh] = [await digitsOf('cust-1'), await digitsOf('cust-1')];
  assert.match(fresh, /^\d{8}$/);
  const call = await open();
  assert.match(said(await keyIn(call, old)), WRONG);
  assert.match(said(await call.press(fresh)), IN);
  const second = await open();
  assert.match(said(await keyIn(second, fresh)), WRONG, 'they were used');
  const late = await digitsOf('cust-1');
  await later(5 * MINUTE);
  const third = await open();
  assert.match(said(await keyIn(third, late)), WRONG, 'five minutes are over');
  // In the call of somebody who has signed in digits are only digits.
  const other = await digitsOf('cust-2');
  assert.doesNotMatch(said(await call.press(other)), IN);
  assert.match(said(await third.press(other)), IN, 'and they are still good');
});

lineTest('of two calls with the same digits at the same moment one signs in', async (t, callWorld) => {
  const { open, digitsOf, ledger, keyIn } = await callWorld(t);
  const digits = await digitsOf('cust-1');
  const calls = await Promise.all([open(), open(), open()]);
  const heard = await Promise.all(calls.map((call) => keyIn(call, digits)));
  assert.equal(heard.filter((one) => IN.test(said(one))).length, 1);
  assert.equal((await ledger(SHOP, 'call.customer.signed_in')).length, 1);
});

lineTest('five wrong tries are the end of it in a call, and thirty in an hour at the tenant, on record, for the rest of the hour', async (t, callWorld) => {
  const { open, digitsOf, ledger, later, keyIn } = await callWorld(t);
  const good = await digitsOf('cust-1');
  const wrong = String((Number(good) + 1) % 10 ** 8).padStart(8, '0');
  const call = await open();
  await call.press('9');
  for (let tries = 0; tries < 4; tries += 1) assert.match(said(await call.press(wrong)), WRONG);
  assert.match(said(await call.press(wrong)), OVER);
  assert.match(said(await call.press(good)), OVER, 'the right ones come too late');
  for (let calls = 0; calls < 5; calls += 1) {
    const next = await open();
    await next.press('9');
    for (let tries = 0; tries < 5; tries += 1) await next.press(wrong);
  }
  assert.match(said(await keyIn(await open(), good)), OVER);
  assert.deepEqual((await ledger(SHOP, 'call.sign_in.refused')).map(({ data }) => data['reason']), ['too_many_wrong_digits']);
  await later(60 * MINUTE);
  assert.match(said(await keyIn(await open(), await digitsOf('cust-1'))), IN);
});

lineTest('only somebody who has signed in on the site is given digits, and only where the tenant takes calls; the page learns the number then and not before', async (t, callWorld) => {
  const world = await callWorld(t);
  const token = world.signIn.token(SHOP, 'cust-1');
  const offered = async (more: object): Promise<unknown> => (await world.call(SHOP, '/v1/disclosure', { body: {}, ...more })).json.telephone;
  assert.equal((await world.call(SHOP, '/v1/calls/code', { body: {} })).status, 401);
  assert.deepEqual([await offered({ token }), await offered({})], [{ number: '97145550100' }, undefined]);
  await withTenant(world.tenant, () => world.server.modules.calls.settings.off(scope, { actor: { kind: 'staff', id: 'demo-admin' }, reason: 'test' }));
  assert.equal((await world.call(SHOP, '/v1/calls/code', { body: {}, token })).status, 404);
  assert.equal(await offered({ token }), undefined);
});

lineTest('without the consents the tenant demands nobody is signed in, and is told where to give them', async (t, callWorld) => {
  const world = await callWorld(t, { settings: { requiredConsent: ['service'] } });
  const { consent } = world.server.modules.trust;
  const actor = { kind: 'staff', id: 'demo-admin' } as const;
  await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use your orders to answer you.' }, actor });
  await consent.activateVersion(scope, { purpose: 'service', version: '1', actor });
  const call = await world.open();
  const digits = await world.digitsOf('cust-1');
  assert.match(said(await world.keyIn(call, digits)), /a consent of yours is missing\. You can give it on our site/);
  const agreed = await world.call(SHOP, '/v1/consent', { token: world.signIn.token(SHOP, 'cust-1'), body: { purpose: 'service', version: '1', granted: true, locale: 'en' } });
  assert.equal(agreed.status, 200, agreed.text);
  assert.match(said(await call.press(digits)), IN, 'the digits were not used up by that');
});

lineTest('a sign-in by digits is never worth a fresh proof, whatever the site had, and the labels of the customer go along: a document for members is told to a member and to nobody else', async (t, callWorld) => {
  const world = await callWorld(t);
  const fresh = { groups: ['members'], acr: 'step_up' };
  const { identity } = world.server.modules;
  await identity.issuers.put(scope, { ...world.signIn.issuer(SHOP), stepUpAcr: ['step_up'] }, demoStaff('platform:demo-operator', SHOP, ['platform:owner']));
  const who = await identity.authenticate(scope, { kind: 'bearer', token: new SecretValue(world.signIn.token(SHOP, 'cust-1', fresh)) });
  assert.equal(who.authLevel, 'step_up', 'on the site it is one');
  await world.ok(SHOP, 'demo-business', '/knowledge/sources', { body: { source: 'lounge', title: 'lounge', name: 'lounge.md', content: 'The members lounge serves breakfast from six.', labels: ['members'] } });
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/sources/lounge/changes', {});
  const ask = 'When does the members lounge serve breakfast?';
  const [member, plain, nobody] = [await world.signedIn('cust-1', fresh), await world.signedIn('cust-2'), await world.open()];
  assert.match(said(await member.say(ask)), /from six/);
  for (const call of [plain, nobody]) assert.doesNotMatch(said(await call.say(ask)), /from six/);
  assert.deepEqual((await world.ledger(SHOP, 'call.customer.signed_in')).map(({ data }) => data['level']), ['authenticated', 'authenticated']);
});

lineTest('the sign-in ends with that of the site: nothing more is done for them, an answer is not told again, and the conversation begins anew', async (t, callWorld) => {
  const world = await callWorld(t);
  const exp = Math.floor(world.now() / 1000) + 10 * 60;
  const call = await world.signedIn('cust-1', { exp });
  await call.say('cancel order DS-20417');
  await world.later(10 * MINUTE);
  assert.doesNotMatch((await call.again()).text, /2 0 4 1 7|cancel/i, 'also when the provider asks for it once more');
  const heard = said(await call.press('1'));
  assert.match(heard, /Your sign-in has ended/);
  assert.deepEqual((await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed'), []);
  assert.match(said(await call.say('where is my order DS-20417')), /needs you to sign in/);
  assert.match(said(await world.keyIn(call, await world.digitsOf('cust-1'))), IN);
});

lineTest('an answer that was being made while the sign-in ended is told to nobody', async (t, callWorld) => {
  let during: (() => Promise<void>) | undefined;
  const world = await callWorld(t, { wrapStore: watched(async (call, args) => {
    // The last write of a turn is its answer.
    if (call === 'kv.set' && String(args[1]) === 'runtime.turns' && during) {
      const run = during;
      during = undefined;
      await run();
    }
  }) });
  const call = await world.signedIn('cust-1', { exp: Math.floor(world.now() / 1000) + 10 * 60 });
  during = () => world.later(11 * MINUTE);
  const heard = said(await call.say('where is my order DS-20417'));
  assert.equal(during, undefined, 'it ended in the middle of the turn');
  assert.match(heard, /Your sign-in has ended/);
  assert.doesNotMatch(heard, /2 0 4 1 7/);
});

lineTest('the number of the caller is worth nothing: the same number is a stranger again in the next call', async (t, callWorld) => {
  const world = await callWorld(t);
  await world.signedIn('cust-1');
  assert.match(said(await (await world.open()).say('where is my order DS-20417')), /needs you to sign in/);
  assert.ok(CALLER.length > 0);
});

lineTest('the next answer to something else ends the waiting for digits: an order number can be keyed again, three silences are the end, and to sign in they press 9 again', async (t, callWorld, form) => {
  const { open, digitsOf, keyIn } = await callWorld(t);
  const call = await open();
  const waits = (): unknown => [call.waits.dtmf.maxDigits, call.waits.dtmf.timeOut];
  await call.press('9');
  assert.match(said(await call.say('where is my order DS-20417')), /needs you to sign in/);
  assert.deepEqual(waits(), [8, 10], 'that answer is about signing in');
  assert.match(said(await call.say('what are your opening hours')), /09:00|9:00/);
  assert.deepEqual(waits(), [20, KEY_SECONDS[form]]);
  const digits = await digitsOf('cust-1');
  assert.match(said(await call.press(digits)), /press 9 first/);
  assert.doesNotMatch(said(await call.press('20417')), /not all 8 digits/);
  assert.match(said(await keyIn(call, digits)), IN);
  const quiet = await open();
  await quiet.press('9');
  await quiet.say('what are your opening hours');
  for (let times = 0; times < 2; times += 1) await quiet.silence();
  assert.match(said(await quiet.silence()), /Goodbye/);
});

lineTest('the waiting for digits ends after twenty steps, whatever they were', async (t, callWorld, form) => {
  const { open } = await callWorld(t);
  const call = await open();
  await call.press('9');
  for (let step = 1; step < 20; step += 1) assert.match(said(await call.press('123')), /not all 8 digits/, `step ${step}`);
  assert.equal(call.waits.dtmf.maxDigits, 8);
  await call.press('123');
  assert.deepEqual([call.waits.dtmf.maxDigits, call.waits.dtmf.timeOut], [20, KEY_SECONDS[form]]);
  assert.doesNotMatch(said(await call.press('123')), /not all 8 digits/);
});

lineTest('keys that nobody asked for are no try to sign in: they are not counted, not kept and not answered as a request, and whoever wants to sign in says so first', async (t, callWorld) => {
  const { open, digitsOf, ledger, keyIn, stored } = await callWorld(t);
  for (let calls = 0; calls < 5; calls += 1) {
    const call = await open();
    for (let tries = 0; tries < 7; tries += 1) assert.match(said(await call.press('98765432')), /press 9 first/);
  }
  assert.deepEqual([await ledger(SHOP, 'call.sign_in.refused'), await ledger(SHOP, 'runtime.turn.completed')], [[], []]);
  // The record of the call has them for as long as the step takes, and no longer.
  assert.ok(!stored('server.calls').includes('98765432'));
  assert.match(said(await keyIn(await open(), await digitsOf('cust-1'))), IN, 'thirty-five of them close the sign-in for nobody');
});

lineTest('whoever copies the digits has ten seconds for the next one, and a part of them is neither a message nor a try', async (t, callWorld, form) => {
  const { open, digitsOf, ledger, stored } = await callWorld(t);
  const call = await open();
  assert.deepEqual([call.waits.dtmf.maxDigits, call.waits.dtmf.timeOut], [20, KEY_SECONDS[form]]);
  await call.press('9');
  const waits = (): unknown => [call.waits.type, call.waits.dtmf.maxDigits, call.waits.dtmf.timeOut];
  assert.deepEqual(waits(), [['dtmf', 'speech'], 8, 10]);
  const digits = await digitsOf('cust-1');
  for (let tries = 0; tries < 6; tries += 1) assert.match(said(await call.press(digits.slice(0, 4))), /not all 8 digits/);
  // Somebody speaks to another person while they look for them, or says nothing, or is not heard: nothing of that is a request that was answered.
  await call.say('wait, I am looking for it');
  await call.say('mm', 0.2);
  await call.lose();
  await call.silence();
  assert.deepEqual(waits(), [['dtmf', 'speech'], 8, 10]);
  assert.equal((await ledger(SHOP, 'runtime.turn.completed')).length, 2);
  assert.ok(stored().includes(`"${digits.slice(0, 4)}"`) && !stored('server.calls').includes(`"${digits.slice(0, 4)}"`));
  assert.match(said(await call.press(digits)), IN);
});
