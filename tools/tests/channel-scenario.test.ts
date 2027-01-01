/** The same conversation on every channel: the web, WhatsApp, the voice and the telephone. The figures, the questions and the actions are those of the governed turns and of nobody else. Decisions 0124, 0125 and 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callTalker, callWorld, eachLine } from './call-kit.js';
import { assertSame, compact, scenario, webTalker, type Heard, type Talker } from './channel-scenario.js';
import { worldOf } from './server-helpers.js';
import { turnOn, voiceTalker } from './voice-kit.js';
import { SHOP, lines } from './whatsapp-kit.js';

const lineTest = eachLine((name, run) => void test(name, run));

test('one script, the web and WhatsApp: the same words, figures and choices, and the same receipts', async (t) => {
  const phones = await lines(t);
  const phone = phones.simulator.phone('971500000001', 'AE.first');
  await phones.enter(phone, 'cust-1');
  const heardOnPhone = (received: Awaited<ReturnType<typeof phones.write>>): Heard => ({ text: received.map(({ text }) => text).join('\n\n'), choices: received.flatMap(({ choices }) => choices.map(({ title }) => title)) });
  const onPhone: Talker = { name: 'whatsapp', say: async (text) => heardOnPhone(await phones.write(phone, text)), choose: async (label) => heardOnPhone(await phones.press(phone, label)), outcomes: (id) => phones.outcomes(SHOP, id) };

  assertSame(await scenario(onPhone), await scenario(await webTalker(t)));
});

test('the same script spoken: the same words, figures and choices, and the same receipts', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const speaker = await voiceTalker(world, { token: world.token(SHOP, 'cust-1') });
  assertSame(await scenario(speaker), await scenario(await webTalker(t)));
});

lineTest('the same script on the telephone: the same words and figures, the same questions, and the same receipts', async (t, callWorld) => {
  const world = await callWorld(t);
  assertSame(await scenario(callTalker(world, await world.signedIn('cust-1'))), await scenario(await webTalker(t)));
});

test('what somebody unknown asks is refused alike on the web, by WhatsApp and on the telephone, and says how to sign in there', async (t) => {
  const asked = 'where is my order DS-20417';
  const [web, phones, calls] = [await worldOf(t), await lines(t), await callWorld(t)];
  const session = await web.session(SHOP);
  const onWeb = String((await web.say(SHOP, session, asked)).json.text);
  assert.ok(onWeb.length > 0);
  const written = (await phones.write(phones.simulator.phone('971500000002'), asked)).map(({ text }) => text).join('\n');
  const call = await calls.open();
  const spoken = (await call.say(asked)).map(({ text }) => text).join('\n');
  for (const text of [written, calls.written()]) assert.ok(compact(text).includes(compact(onWeb)), `${text}\n--- on the web:\n${onWeb}`);
  assert.match(spoken, /press 9/);
  for (const text of [onWeb, written, spoken]) assert.doesNotMatch(text, /processing|out for delivery|shipped/i);
  for (const world of [web, phones, calls]) assert.deepEqual((await world.outcomes(SHOP, 'orders.track_order')).filter((one) => one === 'executed'), []);
});
