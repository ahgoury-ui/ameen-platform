/** A change needs a press on the question's own button or a clear yes to that very question, read before it was answered. Decision 0124. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Received } from '../lib/whatsapp-simulator.mjs';
import { SHOP, lines, said, type LinesOptions } from './whatsapp-kit.js';

const CANCEL = 'orders.cancel_order';
const OLD = /That button belongs to an earlier question\. Nothing was done/;

async function customer(t: TestContext, options: LinesOptions = {}) {
  const world = await lines(t, options);
  const phone = world.simulator.phone('971500000001');
  await world.enter(phone, 'cust-1');
  const done = async (): Promise<number> => (await world.outcomes(SHOP, CANCEL)).filter((one) => one === 'executed').length;
  const ask = async (): Promise<Received> => {
    const [question] = await world.write(phone, 'cancel order DS-20417');
    assert.ok(question?.kind === 'buttons', JSON.stringify(question));
    assert.match(question.text, /DS-20417/, 'what is asked stands beside its buttons');
    return question;
  };
  return { ...world, phone, done, ask };
}

test('the button of an earlier question does nothing and says so; that of the last does it once, however often it is pressed', async (t) => {
  const { phone, press, ask, done, quiet, simulator, enter } = await customer(t);
  const [first, second] = [await ask(), await ask()];
  assert.notEqual(first.choices[0]?.id, second.choices[0]?.id);
  assert.match(said(await press(phone, 'Confirm', first)), OLD);
  assert.equal(await done(), 0);
  // Pressed three times at once, as three messages.
  await Promise.all([1, 2, 3].map(() => phone.tap('Confirm', second)));
  await quiet();
  assert.equal(await done(), 1);
  assert.equal(phone.received.filter(({ text }) => OLD.test(text)).length, 3, 'one from before and the two that came too late');
  // A button is of use in its own conversation only.
  const third = await ask();
  const other = simulator.phone('971500000002');
  await enter(other, 'cust-1');
  assert.match(said(await press(other, 'Confirm', third)), OLD);
  assert.equal(await done(), 1);
});

test('a yes that was written before the question, or that quotes something else, is no yes to it', async (t) => {
  const { phone, write, ask, done, now } = await customer(t);
  const hello = (await write(phone, 'hello')).at(-1);
  const question = await ask();
  await write(phone, 'yes', { at: now() - 60_000 });
  assert.equal(await done(), 0, 'it was on its way when the question was asked');
  const again = (await ask()) ?? question;
  await write(phone, 'yes', { quotes: String(hello?.id) });
  assert.equal(await done(), 0, 'it is an answer to something else');
  const last = await ask();
  assert.notEqual(again.id, last.id);
  await write(phone, 'yes', { quotes: last.id });
  assert.equal(await done(), 1);
});

test('nobody agrees to a question that may never have arrived', async (t) => {
  const { phone, write, done, simulator } = await customer(t, { statuses: false });
  simulator.next({ do: 'vanish' });
  assert.deepEqual(await write(phone, 'cancel order DS-20417'), []);
  const answer = await write(phone, 'yes');
  assert.equal(await done(), 0);
  assert.match(said(answer), /may not have arrived/);
  // Whoever is asked again, sees it, and says yes, has said yes.
  const question = answer.find(({ kind }) => kind === 'buttons');
  assert.match(String(question?.text), /DS-20417/, 'with what it is about, and not as a reminder of something nobody saw');
  await write(phone, 'yes');
  assert.equal(await done(), 1);
});

test('a thumb is no yes, and neither is a picture, a button nobody was given or an unclear word', async (t) => {
  const { phone, write, ask, done, quiet } = await customer(t);
  const question = await ask();
  await phone.send({ type: 'reaction', reaction: { message_id: question.id, emoji: '\u{1f44d}' } });
  await phone.send({ type: 'image', image: { id: '1', caption: 'yes' } });
  for (const id of ['confirm', `${question.choices[0]?.id}0`, String(question.choices[0]?.id).replace(/.$/, '7'), 'x'.repeat(256)]) await phone.send({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'Confirm' } } });
  await quiet();
  assert.equal(await done(), 0);
  await ask();
  await write(phone, 'maybe later');
  assert.equal(await done(), 0);
});
