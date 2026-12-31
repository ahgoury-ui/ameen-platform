/** The question for a consent by WhatsApp: once, what is written meanwhile waits, and nothing is taken for an agreement that could mean something else. Decision 0124. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { HOUR, SHOP, lines, said } from './whatsapp-kit.js';

const scope = tenantScope(SHOP);
const actor = { kind: 'staff', id: 'demo-admin' } as const;
const TEXT = /We use your orders to answer you/;
const HOURS = 'what are your opening hours';

async function place(t: TestContext) {
  const world = await lines(t, { settings: { requiredConsent: ['service'] } });
  const { consent } = world.server.modules.trust;
  const inForce = async (version: string, en: string): Promise<void> => {
    await consent.draftVersion(scope, { purpose: 'service', version, texts: { en, ar: 'نستخدم طلباتك للرد عليك.' }, actor });
    await consent.activateVersion(scope, { purpose: 'service', version, actor });
  };
  await inForce('1', 'We use your orders to answer you.');
  const agreed = async (number: string): Promise<boolean> => (await consent.check(scope, { subjectId: await world.lineOf(number), purpose: 'service' })).granted;
  const turns = async (): Promise<number> => (await world.ledger(SHOP, 'runtime.turn.completed')).length;
  return { ...world, inForce, agreed, turns };
}

test('a consent is asked for once: what is written before the answer waits, which is said once, and all of it is answered after the agreement, in the order it was written', async (t) => {
  const { simulator, write, press, agreed, turns } = await place(t);
  const phone = simulator.phone('971500000001');
  const question = await write(phone, 'hello');
  assert.match(said(question), TEXT);
  assert.match(said(question), /write: I agree, or: I do not agree\. What you write until then waits/);
  assert.match(said(await write(phone, HOURS)), /^Your message waits/);
  assert.deepEqual(await write(phone, 'where is my order DS-20417'), []);
  assert.deepEqual([await turns(), await agreed(phone.number)], [0, false]);
  const answers = await press(phone, 'I agree');
  assert.equal(await turns(), 3);
  assert.match(String(answers[0]?.text), /How can I help/);
  assert.ok(answers.at(-1)?.url, 'the last of them needs a sign-in');
  assert.equal(phone.received.filter(({ text }) => TEXT.test(text)).length, 1);
});

test('typed, only the very words of the button are an agreement, written after the question was read; every other word that sounds like one waits and agrees to nothing', async (t) => {
  const { simulator, write, agreed, turns, now, ledger } = await place(t);
  const phone = simulator.phone('971500000001');
  await write(phone, 'hello');
  for (const words of ['yes', 'ok', 'I agree with my wife', 'agree', 'yes I agree to cancel it', 'نعم', '1']) await write(phone, words);
  await write(phone, 'I agree', { at: now() - 60_000 });
  await write(phone, 'I agree', { quotes: 'wamid.of-something-else' });
  assert.deepEqual([await turns(), await agreed(phone.number), (await ledger(SHOP, 'consent.granted')).length], [0, false, 0]);
  await write(phone, ' i  agree. ');
  assert.equal(await agreed(phone.number), true);
  assert.equal((await ledger(SHOP, 'consent.granted')).length, 1);
  assert.equal(await turns(), 10, 'what waited is answered, and the agreement is no message to the assistant');
  const other = simulator.phone('971500000002');
  await write(other, 'مرحبا');
  assert.match(said(await write(other, 'لا أوافق')), /لم توافق/);
  assert.equal(await agreed(other.number), false);
  await write(other, 'مرحبا');
  assert.equal(other.received.filter(({ text }) => /نستخدم طلباتك/.test(text)).length, 1, 'after a no it is not asked again');
});

test('a question that may not have arrived is asked again; a text that was replaced is not agreed to by its button, and the new one is asked for; the next conversation asks anew', async (t) => {
  const { simulator, write, press, agreed, inForce, later } = await place(t);
  const phone = simulator.phone('971500000001');
  simulator.next({ do: 'vanish' });
  assert.deepEqual(await write(phone, 'hello'), []);
  assert.match(said(await write(phone, 'hello')), TEXT);
  await inForce('2', 'We use your orders and keep them.');
  assert.match(said(await press(phone, 'I agree')), /We use your orders and keep them/);
  assert.equal(await agreed(phone.number), false);
  await later(25 * HOUR);
  assert.match(said(await write(phone, HOURS)), /We use your orders and keep them/);
  await press(phone, 'I agree');
  assert.equal(await agreed(phone.number), true);
});
