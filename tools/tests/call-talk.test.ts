/** What a caller hears, from the first word to the last: the notice, the keys, silence, and a member of staff. Decision 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { QUEUES } from './admin-helpers.js';
import type { SimulatedCall } from '../lib/call-simulator.mjs';
import { SHOP, callWorld, eachLine, said } from './call-kit.js';
import { key } from './server-helpers.js';

const lineTest = eachLine((name, run) => void test(name, run));

const turns = async (world: Awaited<ReturnType<typeof callWorld>>): Promise<number> => (await world.ledger(SHOP, 'runtime.turn.completed')).length;

lineTest('nobody is listened to before they pressed the key of the notice; each language has its own words and its own key, and without a key the call ends', async (t, callWorld) => {
  const world = await callWorld(t);
  const { simulator, ledger, stored } = world;
  const call = simulator.call();
  const first = await call.dial();
  const onlyKeys = (one: SimulatedCall): void => assert.deepEqual([one.waits.type, one.waits.speech, one.waits.dtmf.maxDigits], [['dtmf'], undefined, 1], 'keys, and no words');
  assert.match(said(first), /automated assistant[\s\S]*made into text by the telephone provider[\s\S]*We keep no sound[\s\S]*press 1[\s\S]*مساعد آلي[\s\S]*اضغط 2/);
  assert.ok(first.every(({ whole }) => whole), 'nobody agrees to what they did not hear');
  assert.deepEqual([...new Set(first.map(({ language }) => language))], ['en-US', 'ar']);
  onlyKeys(call);
  assert.deepEqual(await call.press('7'), first, 'another key is no agreement: once more');
  onlyKeys(call);
  assert.match(said(await call.press('3')), /You did not agree, so nothing was listened to[\s\S]*لم توافق/);
  assert.equal(call.ended, true);
  assert.deepEqual([await turns(world), await ledger(SHOP, 'call.notice.accepted')], [0, []]);

  // Silence is no agreement, and words that come all the same are not even written down.
  const quiet = simulator.call();
  await quiet.dial();
  assert.deepEqual(await quiet.silence(), first);
  onlyKeys(quiet);
  const wild = simulator.call();
  await wild.dial();
  const { eventUrl: [next] } = wild.waits;
  const forced = await simulator.bring({ path: simulator.pathOf(next), body: simulator.bodyOf(wild, { text: 'my secret bicycle', confidence: 0.99 }) });
  assert.equal(forced.status, 200);
  assert.deepEqual((simulator.form.read(forced) as any[]).filter(({ action }: any) => action === 'input').map(({ type }: any) => type), [['dtmf']]);
  assert.ok(!stored().includes('bicycle'));
  assert.deepEqual([await turns(world), await ledger(SHOP, 'call.notice.accepted')], [0, []]);

  const second = simulator.call();
  await second.dial();
  onlyKeys(second);
  assert.match(said(await second.press('2')), /شكراً لك/);
  if (world.form === 'vonage') assert.equal(second.waits.speech.saveAudio, false);
  assert.match(said(await second.say('ما هي ساعات العمل')), /[\u0600-\u06ff]{3}/);
  assert.deepEqual((await ledger(SHOP, 'call.notice.accepted')).map(({ data }) => data), [{ version: '1', locale: 'ar' }]);
});

lineTest('an answer has the figures and the words of the turn, may be interrupted, and points nobody to a screen they do not have', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.open();
  const answer = await call.say('what are your opening hours');
  assert.match(said(answer), /09:00/);
  assert.ok(answer.every(({ whole }) => !whole));
  assert.doesNotMatch(said(answer), /https?:|in the chat|click|button/i);
  assert.deepEqual(await call.press('*'), answer, 'the star says it again');
  assert.equal(await turns(world), 1, 'without another turn');
});

lineTest('what needs a sign-in is refused and says how; how to sign in leaves time to do it', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.open();
  assert.match(said(await call.say('where is my order DS-20417')), /needs you to sign in\. To hear how, press 9/);
  assert.match(said(await call.press('9')), /I am on the telephone[\s\S]*8 digits[\s\S]*never tell anybody/);
  const waited: string[] = [];
  for (let step = 0; step < 12; step += 1) waited.push(said(await call.silence()));
  assert.equal(waited.filter((text) => /Take your time/.test(text)).length, 4);
  assert.ok(waited.every((text) => !/did not hear/.test(text)));
  assert.match(said(await call.press(await world.digitsOf('cust-1'))), /You are signed in for this call/);
  assert.match(said(await call.press('9')), /signed in already/);
  assert.match(said(await call.say('where is my order DS-20417')), /D S, 2 0 4 1 7/);
  assert.equal((await world.ledger(SHOP, 'call.customer.signed_in')).length, 1);
});

const executed = async (world: Awaited<ReturnType<typeof callWorld>>): Promise<number> => (await world.outcomes(SHOP, 'orders.cancel_order')).filter((one) => one === 'executed').length;
const cancel = async (call: SimulatedCall): Promise<void> => {
  const question = await call.say('cancel order DS-20417');
  assert.ok(question.every(({ whole }) => whole), 'what follows begins after its end');
  assert.match(said(question), /D S, 2 0 4 1 7[\s\S]*press 1 for yes, or 2 for no/);
};

lineTest('a hum, a yes heard badly and a yes without a certainty do nothing: the question is asked again', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  for (const [words, certainty] of [['hmm', 0.95], ['yes', 0.3], ['yes', null]] as const) {
    await cancel(call);
    assert.match(said(await call.say(words, certainty)), /did not hear a clear answer, and nothing was done[\s\S]*press 1 for yes/, words);
    assert.match(said(await call.press('2')), /not carried out/);
  }
  assert.equal(await executed(world), 0);
});

lineTest('a question is played to its end and answered by a key or by a plain yes, and the keys mean that only while something is asked', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  await cancel(call);
  assert.match(said(await call.press('1')), /cancelled/);
  await cancel(call);
  const spoken = said(await call.say('yes, confirm'));
  // Where the certainty is only a mean nobody knows how surely a yes was heard: the key it is, then.
  if (world.form === 'telnyx') assert.match(spoken, /did not hear a clear answer, and nothing was done[\s\S]*press 1 for yes/);
  assert.match(world.form === 'telnyx' ? said(await call.press('1')) : spoken, /cancelled/);
  assert.equal(await executed(world), 2);
  await call.press('1');
  assert.equal(await executed(world), 2);
});

lineTest('an open question is asked again after silence, a loss or a wrong key, and what waited is said not to be done when the call ends', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  const question = said(await call.say('cancel order DS-20417'));
  assert.equal(said(await call.silence()), `I did not hear anything.\n${question}`);
  // What got lost at Telnyx looks like silence to us: it only goes on in the script.
  const isTold = world.form === 'vonage';
  if (isTold) assert.match(said(await call.lose()), /did not reach me, and nothing was done with it/);
  else assert.equal(said(await call.press('#')), `Are you still there?\n${question}`);
  if (isTold) {
    assert.ok(said(await call.silence()).endsWith(question));
    assert.ok(said(await call.silence()).startsWith('Are you still there?'));
  }
  assert.match(said(await call.silence()), /What waited for your answer was not carried out\. Goodbye/);
  assert.equal(call.ended, true);
  assert.equal(await executed(world), 0);
  const other = await world.signedIn('cust-1');
  await other.say('cancel order DS-20417');
  assert.match(said(await other.press('#')), isTold ? /did not reach me[\s\S]*press 1 for yes/ : /did not hear anything[\s\S]*press 1 for yes/);
  // Without a question a long answer is not said again: that is what the star is for.
  await other.press('2');
  assert.equal(said(await other.silence()), 'I did not hear anything.');
});

lineTest('keys are what they are: digits after a question for a value are the value, and are not read back as something heard', async (t, callWorld) => {
  const world = await callWorld(t);
  const call = await world.signedIn('cust-1');
  const { said: before } = call;
  const asked = said(await call.say('where is my order'));
  const answer = said(await call.press('20417'));
  assert.doesNotMatch(answer, /I heard/, `${asked}\n${answer}`);
  assert.ok(before.length > 0);
  assert.equal((await world.ledger(SHOP, 'call.customer.signed_in')).length, 1);
});

lineTest('nobody is put through: the request is opened, that is said honestly, and what a member of staff writes is read out in their name, once', async (t, callWorld) => {
  const world = await callWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
  const desk = (path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, 'demo-desk', path, body === undefined ? {} : { body });
  const take = async (): Promise<string> => {
    const { items } = await desk('/cases');
    assert.equal(items.length, 1, JSON.stringify(items));
    await desk(`/cases/${items[0].id}/take`, {});
    return `/cases/${items[0].id}`;
  };
  const call = await world.signedIn('cust-1');
  let heard = said(await call.press('0'));
  if (/press 1 for yes/.test(heard)) heard = said(await call.press('1'));
  assert.match(heard, /Nobody can put this call through or call you back[\s\S]*After the call you find it in the chat on our site/);
  assert.doesNotMatch(heard, /transfer you|connect you|will call/i);
  // They wait longer than somebody who is gone would be waited for.
  const waited: string[] = [];
  for (let step = 0; step < 8; step += 1) waited.push(said(await call.silence()));
  assert.equal(waited.filter((text) => /Nothing has been written to you yet/.test(text)).length, 2);
  assert.equal(call.ended, false);
  const at = await take();
  await desk(`${at}/message`, { text: 'Your refund for DS-20417 is AED 99.00.', key: key() });
  const read = said(await call.silence());
  assert.match(read, /A member of staff writes:\nYour refund for D S, 2 0 4 1 7 is 99 UAE dirhams\./);
  assert.doesNotMatch(said(await call.silence()), /refund/);
  // What the caller says goes to them, and the assistant does not answer.
  const passed = said(await call.say('It is about my red bicycle'));
  assert.doesNotMatch(passed, /Nobody can put this call through/, 'that is said once');
  assert.ok((await desk(at)).lines.some(({ from, text }: any) => from === 'customer' && text === 'It is about my red bicycle'));
  await desk(`${at}/end`, { as: 'to_assistant' });
  assert.match(said(await call.say('hello')), /How can I help/);
});

lineTest('somebody who has not signed in and asks for a person hears that it reaches them in this call only', async (t, callWorld) => {
  const world = await callWorld(t);
  await world.twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
  const call = await world.open();
  let heard = said(await call.press('0'));
  if (/press 1 for yes/.test(heard)) heard = said(await call.press('1'));
  assert.match(heard, /cannot reach you after this call, because you are not signed in/);
  assert.equal((await world.ok(SHOP, 'demo-desk', '/cases')).items.length, 1);
});
