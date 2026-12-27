/**
 * The findings of the third review of the runtime, on the real packs and the real gateway: an
 * account identifier reaches the action it was asked for, an amount in another currency is not
 * taken, a yes without a time of arrival is no yes, and counting never changes a turn.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionRequest, ConfirmationSubmission, TurnRequest } from '@ameen/kernel';
import { tell, watched, worldOf } from './runtime-helpers.js';

const TRANSFER = 'transfer 500 from my current account to Omar Sample';
const logOf = () => ({ requests: [] as ActionRequest[], confirmations: [] as ConfirmationSubmission[] });

test('bank: a beneficiary is added with an account identifier of the United Arab Emirates and of the United Kingdom, written together or in groups', async (t) => {
  for (const [index, written] of ['AE070331234567890123456', 'AE07 0331 2345 6789 0123 456', 'GB82WEST12345698765432', 'GB82 WEST 1234 5698 7654 32'].entries()) {
    const log = logOf();
    const world = await worldOf(t, { wrapActions: watched(log) });
    const sessionId = `iban-${index}`;
    let reply = (await tell(world, 'add a beneficiary', { sessionId })).response;
    for (let asked = 0; asked < 4 && reply.status === 'needs_input'; asked += 1) {
      const slot = (reply.ui.at(-1)?.props as { slot?: string } | undefined)?.slot ?? '';
      world.clock.advance(1000);
      reply = (await tell(world, /iban/i.test(`${slot} ${reply.text}`) ? written : /bank/i.test(reply.text) ? 'Demo Bank' : 'Sara Sample', { sessionId })).response;
    }
    assert.equal(reply.status, 'needs_confirmation', `${written}: ${reply.text}`);
    world.clock.advance(1000);
    const done = (await tell(world, 'yes', { sessionId })).response;
    assert.equal(done.status, 'answered', `${written}: ${done.text}`);
    const sent = log.requests.find(({ actionId }) => actionId === 'payments.add_beneficiary');
    assert.equal(sent?.args['iban'], written.replace(/ /g, ''), written);
    assert.equal(log.confirmations.filter(({ accepted }) => accepted).length, 1);
  }
});

test('bank: an amount with another currency beside it is not taken, in the first message and as an answer, and the question says which currency is meant', async (t) => {
  for (const [index, say] of ['transfer 500 USD from my current account to Omar Sample', 'transfer USD 500 from my current account to Omar Sample', 'transfer $500 from my current account to Omar Sample', 'transfer 500 dollars from my current account to Omar Sample', 'transfer 5000000000 from my current account to Omar Sample',
    ...['500 US dollars', '500 US$', '500 U.S. dollars', '500 American dollars', 'USD: 500', '500k', '500 K', '5 thousand', '5 million', '5 ألف', '50 ألفاً', '20 مليوناً', '5 أَلْف', '50 دولاراً', '50 بالدولار', '5 grand', '5 000', '-500', '- 500', '–500'].map((amount) => `transfer ${amount} from my current account to Omar Sample`)].entries()) {
    const log = logOf();
    const world = await worldOf(t, { wrapActions: watched(log) });
    const sessionId = `usd-${index}`;
    const first = (await tell(world, say, { sessionId })).response;
    assert.equal(first.status, 'needs_input', `${say}: ${first.text}`);
    assert.match(first.text, /in AED/, say);
    world.clock.advance(1000);
    for (const answer of ['500 USD', 'USD 500', '500 usd', '$500', '500 US dollars', '500k', '-500']) {
      const again = (await tell(world, answer, { sessionId })).response;
      assert.equal(again.status, 'needs_input', `${answer}: ${again.text}`);
      assert.match(again.text, /in AED/, answer);
      world.clock.advance(1000);
    }
    assert.equal(log.requests.filter(({ actionId }) => actionId === 'payments.domestic_transfer').length, 0, say);
    // The amount as the question asked for it is taken.
    const shown = (await tell(world, '500', { sessionId })).response;
    assert.equal(shown.status, 'needs_confirmation', shown.text);
    assert.equal(log.requests.find(({ actionId }) => actionId === 'payments.domestic_transfer')?.args['amount'], '500');
  }
  // The currency of the action, as the pack's own hint names it, is no other currency.
  for (const [index, say] of ['transfer 500 AED from my current account to Omar Sample', 'transfer aed 500 from my current account to Omar Sample', 'transfer AED: 500 from my current account to Omar Sample', 'transfer 500, from my current account to Omar Sample', TRANSFER].entries()) {
    const log = logOf();
    const world = await worldOf(t, { wrapActions: watched(log) });
    assert.equal((await tell(world, say, { sessionId: `aed-${index}` })).response.status, 'needs_confirmation', say);
    assert.equal(log.requests[0]?.args['amount'], '500', say);
  }
});

test('bank: an amount in the currency of the pack is taken as customers write it, in the first message and as an answer, in both languages; one in another currency is asked for, and the reply says why', async (t) => {
  const sent = async (say: readonly string[], sessionId: string) => {
    const log = logOf();
    const world = await worldOf(t, { wrapActions: watched(log) });
    let reply;
    for (const text of say) {
      reply = (await tell(world, text, { sessionId })).response;
      world.clock.advance(1000);
    }
    return { reply, amount: log.requests.find(({ actionId }) => actionId === 'payments.domestic_transfer')?.args['amount'] };
  };
  for (const [index, [written, amount]] of ([['500 AED', '500'], ['AED 500', '500'], ['500 dirhams', '500'], ['Dhs 500', '500'], ['٥٠٠ درهم', '500'], ['٥٠٠ درهم إماراتي', '500'], ['1,500.50 AED', '1500.5'], ['AED 1,500.50', '1500.5']] as const).entries()) {
    const at_once = await sent([`transfer ${written} from my current account to Omar Sample`], `own-${index}`);
    assert.deepEqual([at_once.reply?.status, at_once.amount], ['needs_confirmation', amount], `${written}: ${at_once.reply?.text}`);
    const answered = await sent(['transfer money from my current account to Omar Sample', written], `own-answer-${index}`);
    assert.deepEqual([answered.reply?.status, answered.amount], ['needs_confirmation', amount], `${written}: ${answered.reply?.text}`);
  }
  for (const [index, written] of ['500 USD', '$500', '500 دولار', '٥٠٠ درهم مغربي', '500 Moroccan dirhams'].entries()) {
    for (const say of [[`transfer ${written} from my current account to Omar Sample`], ['transfer money from my current account to Omar Sample', written]]) {
      const { reply, amount } = await sent(say, `foreign-${index}-${say.length}`);
      assert.deepEqual([reply?.status, amount], ['needs_input', undefined], `${written}: ${reply?.text}`);
      assert.match(reply?.text ?? '', /has to be in AED/, written);
    }
  }
});

test('a sentence is no order or booking number, also when the list to choose from is empty', async (t) => {
  for (const [pack, list, say, answers, value] of [
    ['generic', 'orders.track_order', 'cancel my order', ['I do not know it', 'the blue one'], 'AB-1001'],
    ['hospitality', 'reservations.list_my_stays', 'cancel my booking', ['the one in May', 'I do not know it'], 'BK-2001'],
  ] as const) {
    const log = logOf();
    const world = await worldOf(t, { packIds: [pack], wrapActions: watched(log, (request, outcome) => (request.actionId === list ? { ...outcome, result: { orders: [], stays: [] } } as typeof outcome : outcome)) });
    const say_ = async (text: string) => {
      const { response } = await tell(world, text, {}, world.runtime, pack);
      world.clock.advance(1000);
      return response;
    };
    assert.equal((await say_(say)).status, 'needs_input', say);
    for (const answer of answers) assert.equal((await say_(answer)).status, 'needs_input', answer);
    assert.equal((await say_(value)).status, 'needs_confirmation', value);
  }
});

test('bank: a typed yes whose time of arrival is missing or cannot be read is no yes; one that states it is', async (t) => {
  for (const [index, receivedAt] of [undefined, 'x', ''].entries()) {
    const log = logOf();
    const world = await worldOf(t, { wrapActions: watched(log) });
    const sessionId = `at-${index}`;
    await tell(world, TRANSFER, { sessionId });
    world.clock.advance(1000);
    const reply = (await tell(world, 'yes', { sessionId, receivedAt } as Partial<TurnRequest>)).response;
    assert.equal(log.confirmations.filter(({ accepted }) => accepted).length, 0, String(receivedAt));
    assert.notEqual(reply.status, 'answered');
    world.clock.advance(1000);
    assert.equal((await tell(world, 'yes', { sessionId })).response.status, 'answered');
    assert.equal(log.confirmations.filter(({ accepted }) => accepted).length, 1);
  }
});

test('bank: a counter that throws changes nothing of a turn: the question is shown, and the yes to it is taken', async (t) => {
  const log = logOf();
  const world = await worldOf(t, { wrapActions: watched(log), runtime: { telemetry: { counter: () => { throw new Error('the counter broke'); } } } } as never);
  const shown = (await tell(world, TRANSFER)).response;
  assert.equal(shown.status, 'needs_confirmation', shown.text);
  world.clock.advance(1000);
  assert.equal((await tell(world, 'yes')).response.status, 'answered');
});
