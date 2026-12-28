/**
 * Assent is bound to exactly one question that was shown: its id, its action and the values as
 * they were shown. A press answers the question whose id it carries and no other; a typed yes
 * answers only the question the reply before it showed; only the customer in person says yes, and
 * whoever answers is named to the gateway as who they are. An answer that is held back leaves the
 * question as it was.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActorRef, type JsonObject, type JsonValue, type TurnInput, type TurnResponse } from '@ameen/kernel';
import type { RuntimeMode } from '../src/index.js';
import { audits, harness, pressOn, type Harness } from './harness.js';

const NOTE = 'order note: leave it at the door';
const OTHER_NOTE = 'order note: ring the bell twice';
const CANCEL = 'cancel order ab-1001';
const BOTH = `${CANCEL} and ${NOTE}`;
const STAFF: ActorRef = { kind: 'staff', id: 'bob' };
const scope = tenantScope('demo-shop');
const setMode = (h: Harness, mode: RuntimeMode): Promise<void> => h.runtime.switches.set(scope, { mode, by: { kind: 'staff', id: 'ops-1' }, reason: 'test' });
const done = (h: Harness, action: string): number => h.executed.get(action) ?? 0;
const idOn = (response: TurnResponse): string => String((pressOn(response, 'confirm') as { value?: { question?: string } }).value?.question);
/** A node that waits for the session as long as it takes, and lets the turn that holds it go on meanwhile. */
const patient = (h: Harness) => h.node({ wait: () => new Promise<void>((resolve) => setImmediate(resolve)), limits: { busyRetries: 5000 } });
const pressWith = (question: JsonValue | undefined, kind: 'confirm' | 'cancel' = 'confirm'): TurnInput => ({ kind: 'ui_action', actionId: kind, ...(question === undefined ? {} : { value: { question } }) });

test('every question that waits for a yes carries an id of its own in both buttons, and nothing else names it', async () => {
  const ids = new Set<string>();
  for (const say of [NOTE, CANCEL, NOTE, CANCEL]) {
    const h = harness();
    const { response } = await h.tell(say);
    const buttons = response.ui.flatMap((payload) => payload.actions ?? []).filter(({ kind }) => kind === 'confirm' || kind === 'cancel');
    assert.deepEqual(buttons.map(({ kind }) => kind), ['confirm', 'cancel']);
    const [id] = buttons.map(({ value }) => (value as JsonObject)['question']);
    assert.match(String(id), /^q[a-p]{32}$/, 'from the random source, in letters only');
    assert.deepEqual(buttons.map(({ value }) => value), [{ question: id }, { question: id }]);
    assert.ok(!response.text.includes(String(id)), 'the id is not in the text');
    ids.add(String(id));
  }
  assert.equal(ids.size, 4, 'no id comes twice');
});

for (const [name, say, action] of [['a write the runtime shows', NOTE, 'orders.note'], ['a confirmation of the gateway', CANCEL, 'orders.cancel']] as const) {
  test(`${name}: a press without the id, with another id or with an id that is no text changes nothing and says so; the question stays`, async () => {
    const h = harness();
    const asked = await h.tell(say);
    for (const wrong of [undefined, 'q'.padEnd(33, 'a'), idOn(asked.response).toUpperCase(), `${idOn(asked.response)}a`, '', 7, { question: idOn(asked.response) }, [idOn(asked.response)], true] as const) {
      const pressed = await h.tell(pressWith(wrong as JsonValue | undefined));
      assert.match(pressed.response.text, /no longer open\. Nothing was changed\.[\s\S]*Still waiting for your answer/, JSON.stringify(wrong));
      assert.equal(pressed.response.status, 'needs_confirmation');
      assert.equal(idOn(pressed.response), idOn(asked.response), 'the card that is shown again is the same question');
    }
    assert.deepEqual([done(h, action), h.confirmations.filter(({ accepted }) => accepted).length, h.requests.filter((one) => one.actionId === 'orders.note').length], [0, 0, 0]);
    assert.equal((await h.tell(pressOn(asked.response, 'confirm'))).response.status, 'answered');
    assert.equal(done(h, action), 1);
  });

  test(`${name}: pressed twice, it is carried out once`, async () => {
    const h = harness();
    const asked = await h.tell(say);
    const [first, second] = [await h.tell(pressOn(asked.response, 'confirm')), await h.tell(pressOn(asked.response, 'confirm'))];
    assert.equal(first.response.status, 'answered');
    assert.match(second.response.text, /nothing waiting for an answer/);
    assert.equal(done(h, action), 1);
    // Two presses that arrive together are served one after the other, and the second finds nothing open.
    const both = harness();
    const again = await both.tell(say);
    const replies = await Promise.all([both.tell(pressOn(again.response, 'confirm'), {}, patient(both)), both.tell(pressOn(again.response, 'confirm'), {}, patient(both))]);
    assert.equal(done(both, action), 1, replies.map(({ response }) => response.text).join(' | '));
  });
}

test('the card of a question that another one replaced: its Confirm and its Cancel change nothing, and the new question is carried out as it was shown', async () => {
  const h = harness();
  const a = await h.tell(NOTE);
  const b = await h.tell(OTHER_NOTE);
  assert.equal(b.response.status, 'needs_confirmation');
  assert.notEqual(idOn(a.response), idOn(b.response));
  for (const kind of ['confirm', 'cancel'] as const) {
    const old = await h.tell(pressOn(a.response, kind));
    assert.match(old.response.text, /no longer open\. Nothing was changed\./);
    assert.equal(idOn(old.response), idOn(b.response), 'the question that is open is shown again');
  }
  assert.equal(h.requests.filter(({ actionId }) => actionId === 'orders.note').length, 0);
  assert.equal((await h.tell(pressOn(b.response, 'confirm'))).response.status, 'answered');
  assert.deepEqual(h.requests.filter(({ actionId }) => actionId === 'orders.note').map(({ args }) => args['note']), ['ring the bell twice']);
});

test('the yes is to the values that were shown: a proposal that no longer is what its question showed is not carried out', async () => {
  const h = harness();
  const asked = await h.tell(NOTE);
  // What the session holds is changed behind the runtime's back.
  const { kv } = h.storage;
  const forged = h.node({ storage: { ...h.storage, kv: { ...kv, get: async (...args: Parameters<typeof kv.get>) => {
    const entry = await kv.get(...args);
    const proposal = ((entry?.value as JsonObject | undefined)?.['dialogue'] as JsonObject | undefined)?.['proposal'] as { args: JsonObject } | undefined;
    if (proposal) proposal.args = { ...proposal.args, note: 'leave it with the neighbour' };
    return entry;
  } } } as never });
  assert.match((await h.tell('yes', {}, forged)).response.text, /no longer open\. Nothing was changed\./);
  // That closed the question: nothing of it is left to press.
  assert.match((await h.tell(pressOn(asked.response, 'confirm'), {}, forged)).response.text, /nothing waiting for an answer/);
  assert.deepEqual([done(h, 'orders.note'), h.requests.filter(({ actionId }) => actionId === 'orders.note').length], [0, 0]);
  // And a question that was put to another customer is not this customer's to answer.
  const mine = harness();
  const shown = await mine.tell(NOTE);
  const others = mine.node({ storage: { ...mine.storage, kv: { ...mine.storage.kv, get: async (...args: Parameters<typeof kv.get>) => {
    const entry = await mine.storage.kv.get(...args);
    const question = ((entry?.value as JsonObject | undefined)?.['dialogue'] as JsonObject | undefined)?.['question'] as { customerId?: string } | undefined;
    if (question) question.customerId = 'cust-8';
    return entry;
  } } } as never });
  for (const yes of ['yes', pressOn(shown.response, 'confirm')]) assert.equal((await mine.tell(yes, {}, others)).response.status, 'refused');
  assert.equal(done(mine, 'orders.note'), 0);
});

test('a typed yes answers only the question the reply before it showed, never one its own message brought up', async () => {
  // Two yeses arrive together. The first carries out what was shown, and brings up the next write; the second was sent before that question existed.
  const h = harness();
  assert.equal((await h.tell(BOTH)).response.status, 'needs_confirmation');
  const node = patient(h);
  const replies = await Promise.all([h.tell('yes', {}, node), h.tell('yes', {}, node)]);
  assert.deepEqual([done(h, 'orders.cancel'), done(h, 'orders.note')], [1, 0], replies.map(({ response }) => response.text).join(' | '));
  assert.equal(h.requests.filter(({ actionId }) => actionId === 'orders.note').length, 0);
  assert.match(replies[1].response.text, /arrived before the question was shown\. Nothing was changed\.[\s\S]*Still waiting for your answer: Add a note/);
  // The reply to the second yes showed the question: now a yes is an answer to it.
  assert.equal((await h.tell('yes')).response.status, 'answered');
  assert.equal(done(h, 'orders.note'), 1);

  // The same when the second yes is served later but was received before the reply that shows the question was ready.
  const late = harness();
  await late.tell(BOTH);
  late.clock.advance(5000);
  const early = new Date(late.clock.now() - 1).toISOString();
  late.clock.advance(3000);
  assert.match((await late.tell('yes')).response.text, /Please confirm: Add a note/);
  const second = await late.tell('ok', { receivedAt: early });
  assert.match(second.response.text, /arrived before the question was shown/);
  assert.equal(done(late, 'orders.note'), 0);
  // A no is taken whenever it comes: nothing can come of it.
  const no = harness();
  await no.tell(BOTH);
  await Promise.all([no.tell('yes', {}, patient(no)), no.tell('no', {}, patient(no))]);
  assert.equal(done(no, 'orders.note'), 0);
});

test('a single question and two yeses that arrive together: carried out once', async () => {
  for (const [say, action] of [[CANCEL, 'orders.cancel'], [NOTE, 'orders.note']] as const) {
    const h = harness();
    await h.tell(say);
    const node = patient(h);
    await Promise.all([h.tell('yes', {}, node), h.tell('yes', {}, node), h.tell('ok', {}, node)]);
    assert.equal(done(h, action), 1);
  }
});

test('whoever is not the customer is told in the language of the conversation why their yes is not one', async () => {
  const h = harness();
  const { response } = await h.tell(NOTE, { locale: 'ar' });
  const held = await h.tell(pressOn(response, 'confirm'), { locale: 'ar', actor: STAFF });
  assert.equal(held.response.status, 'refused');
  assert.match(held.response.text, /ليس لديك إذن لهذا الطلب/);
  assert.doesNotMatch(held.response.text, /permission|allowed/i);
});

test('a yes that is held back leaves the question as it was: the same id, and the customer can still answer it', async () => {
  for (const [say, action] of [[NOTE, 'orders.note'], [CANCEL, 'orders.cancel']] as const) {
    // Held back by safe mode.
    const safe = harness();
    const asked = await safe.tell(say);
    await setMode(safe, 'safe');
    for (const yes of ['yes', pressOn(asked.response, 'confirm')]) {
      const held = await safe.tell(yes);
      assert.equal(held.response.status, 'refused');
      assert.match(held.response.text, /limited at the moment[\s\S]*Still waiting for your answer/);
      assert.equal(idOn(held.response), idOn(asked.response));
    }
    assert.equal(done(safe, action), 0);
    await setMode(safe, 'normal');
    assert.equal((await safe.tell(pressOn(asked.response, 'confirm'))).response.status, 'answered', 'the first card is still good');
    assert.equal(done(safe, action), 1);

    // Held back because it is not the customer who says yes.
    const h = harness();
    const shown = await h.tell(say);
    for (const yes of ['yes', pressOn(shown.response, 'confirm'), ...(shown.response.confirmation ? [{ kind: 'confirmation', token: shown.response.confirmation.token, accepted: true } as const] : [])]) {
      for (const actor of [STAFF, { kind: 'external_agent', id: 'bot', onBehalfOf: { kind: 'customer', id: 'cust-7' } }, { kind: 'customer', id: 'cust-8' }] as const) {
        const held = await h.tell(yes, { actor });
        assert.equal(held.response.status, 'refused', `${JSON.stringify(yes)} by ${actor.kind}: ${held.response.text}`);
        assert.equal(idOn(held.response), idOn(shown.response));
      }
    }
    assert.deepEqual([done(h, action), h.confirmations.length, h.requests.filter((one) => one.actionId === 'orders.note').length], [0, 0, 0]);
    assert.equal(audits(h, 'runtime.confirmation.refused').every(({ data }) => data['reason'] === 'not_the_customer'), true);
    assert.equal((await h.tell('yes')).response.status, 'answered', 'the customer says yes afterwards, and it is good');
    assert.equal(done(h, action), 1);
  }
});

test('whoever answers is named to the gateway as who they are, and a press on an action by somebody else is no yes of the customer', async () => {
  // Policy asks about this action although the action does not say so.
  const h = harness({ asks: ['orders.note'] });
  assert.equal((await h.tell({ kind: 'ui_action', actionId: 'x', value: { choose: 'orders.note' } }, { actor: STAFF })).response.status, 'needs_input');
  const chosen = await h.tell('fragile', { actor: STAFF });
  assert.deepEqual([h.requests.length, h.confirmations.length], [0, 0], 'a press that names an action shows it and sends nothing');
  assert.equal(chosen.response.status, 'needs_confirmation', chosen.response.text);
  for (const yes of ['yes', pressOn(chosen.response, 'confirm')]) assert.equal((await h.tell(yes, { actor: STAFF })).response.status, 'refused');
  assert.deepEqual([h.requests.length, h.confirmations.length, done(h, 'orders.note')], [0, 0, 0]);
  // The customer in person says yes: the request and the answer to policy's question go out under the customer's turn.
  const mine = await h.tell(pressOn(chosen.response, 'confirm'));
  assert.equal(mine.response.status, 'answered', mine.response.text);
  assert.deepEqual([done(h, 'orders.note'), h.confirmations.map(({ accepted, actor }) => [accepted, actor])], [1, [[true, { kind: 'customer', id: 'cust-7' }]]]);
  // A no of somebody else is no answer either, and the question stays. When their next message gives the write up, the gateway is told so under their own name, never under the customer's.
  const no = harness();
  const waiting = await no.tell(CANCEL);
  const refused = await no.tell('no', { actor: STAFF });
  assert.deepEqual([refused.response.status, idOn(refused.response), no.confirmations.length], ['refused', idOn(waiting.response), 0]);
  assert.match(refused.response.text, /^This is not available here: Cancel an order\. You do not have permission for this request\.\n\nStill waiting for your answer: Cancel an order\.$/);
  await no.tell('when are you open', { actor: STAFF });
  assert.deepEqual(no.confirmations.map(({ accepted, actor }) => [accepted, actor]), [[false, STAFF]]);
  // And the customer's own answers under the customer's.
  const own = harness();
  await own.tell(CANCEL);
  await own.tell('yes');
  assert.deepEqual(own.confirmations.map(({ accepted, actor }) => [accepted, actor]), [[true, { kind: 'customer', id: 'cust-7' }]]);
  for (const one of [...no.confirmations, ...own.confirmations, ...h.confirmations]) assert.ok(one.actor.kind !== 'customer' || one.actor.id === 'cust-7');
});
