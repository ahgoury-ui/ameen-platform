/** When a tenant may begin something new: never a "no" that the ledger does not say, never a "no" because something is broken, and hardly any work for a tenant without a limit. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CountState } from '@ameen/trust';
import { FRESH_MS } from '../src/metering/limiter.js';
import type { Metering } from '../src/metering/index.js';
import { FEBRUARY, SHOP, checkedPlan, office, type Office } from './metering-kit.js';

const STOP = { measures: { turns: { included: 4, above: 'stop' }, conversations: { included: 2, above: 'stop' }, voiceMinutes: { included: 1, above: 'stop' } } };
const ask = ({ limiter }: Metering, newConversation = false) => limiter.turn(SHOP, { newConversation });

/** Counts what is read of the count itself. */
function spied({ meter }: Metering): { last: number; refresh: number; fail: boolean } {
  const seen = { last: 0, refresh: 0, fail: false };
  for (const name of ['last', 'refresh'] as const) {
    const run = (meter[name] as (...args: unknown[]) => Promise<CountState>).bind(meter);
    Object.assign(meter, { [name]: async (...args: unknown[]) => {
      seen[name] += 1;
      if (seen.fail) throw new Error('the store is away');
      return run(...args);
    } });
  }
  return seen;
}
const notices = async (at: Office): Promise<unknown[]> => (await at.records()).filter(({ body }) => String(body['type']).startsWith('metering.limit.')).map(({ body }) => [String(body['type']).slice(15), (body['data'] as any).measure, (body['data'] as any).period]);

test('without a plan that can say no, one small read in ten seconds is all it costs, and the ledger is not touched', async () => {
  for (const plan of [undefined, checkedPlan({ measures: { turns: { included: 0, above: { price: '1' } } } })]) {
    const at = await office();
    if (plan) await at.plan(plan, '2027-01');
    const { metering, inside } = at.server();
    await inside(({ meter }) => meter.refresh(SHOP));
    const seen = spied(metering);
    for (let turn = 0; turn < 50; turn += 1) assert.equal(await inside((own) => ask(own, true)), undefined);
    assert.deepEqual([seen.last, seen.refresh], [1, 0]);
    at.time.now += FRESH_MS;
    await inside((own) => ask(own));
    assert.deepEqual([seen.last, seen.refresh], [2, 0]);
  }
});

test('what is included is given to the last one, then a new request is turned away until the month is over', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  const { inside } = at.server();
  for (let turn = 0; turn < 4; turn += 1) {
    assert.equal(await inside((own) => ask(own, turn === 0)), undefined, `turn ${turn}`);
    await at.turn(`t-${turn}`, turn === 0 ? { opens: true } : {});
  }
  assert.equal(await inside((own) => ask(own)), 'turns');
  at.time.now = FEBRUARY;
  assert.equal(await inside((own) => ask(own)), undefined, 'also before anybody closed the month that is over');
});

test('a limit on conversations is asked for only when one would begin', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  await at.turn('t-1', { opens: true });
  await at.turn('t-2', { opens: true });
  const { inside } = at.server();
  assert.equal(await inside((own) => ask(own, true)), 'conversations');
  assert.equal(await inside((own) => ask(own, false)), undefined);
});

test('what was only begun is no reason for a "no": before one is given the ledger is counted', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  const { metering, inside } = at.server();
  const seen = spied(metering);
  // Nine were let go on and none of them came to anything: refused, failed, or not ended yet.
  for (let turn = 0; turn < 9; turn += 1) assert.equal(await inside((own) => ask(own)), undefined);
  assert.ok(seen.refresh >= 2);
  // Another server did the work: this one learns it from the ledger, and not only when its ten seconds are over.
  for (const id of ['a', 'b', 'c', 'd']) await at.turn(id);
  const answers = [];
  for (let turn = 0; turn < 5; turn += 1) answers.push(await inside((own) => ask(own)));
  assert.equal(answers.at(-1), 'turns');
});

test('while the count cannot be read a request goes on, and the trouble is told; what was used up before stays so', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  const { metering, inside } = at.server();
  const seen = spied(metering);
  seen.fail = true;
  assert.equal(await inside((own) => ask(own, true)), undefined);
  assert.deepEqual(at.trouble, ['limit of demo-shop']);
  seen.fail = false;
  for (const id of ['a', 'b', 'c', 'd']) await at.turn(id);
  assert.equal(await inside((own) => ask(own)), 'turns');
  seen.fail = true;
  at.time.now += 10 * FRESH_MS;
  assert.equal(await inside((own) => ask(own)), 'turns');
  at.time.now = FEBRUARY;
  assert.equal(await inside((own) => ask(own)), undefined, 'and no longer than its month');
});

test('sound is taken until its minutes are used up', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  const { inside } = at.server();
  assert.equal(await inside(({ limiter }) => limiter.voice(SHOP)), false);
  await at.entry('voice.sound.used', { what: 'heard', ms: 1000, channel: 'web' });
  assert.equal(await inside(({ limiter }) => limiter.voice(SHOP)), true);
});

test('the notice comes once for each measure and month: near the end and at it, with what happens then, and for a charge as well', async () => {
  const at = await office();
  await at.plan(checkedPlan({ measures: { turns: { included: 5, above: { price: '1' } }, conversations: { included: 1, above: 'stop' }, actions: { included: 0, above: { price: '1' } } } }), '2027-01');
  const { inside, usage } = at.server();
  for (const id of ['a', 'b', 'c']) await at.turn(id);
  await usage.tend();
  assert.deepEqual(await notices(at), []);
  await at.turn('d', { opens: true });
  for (let round = 0; round < 3; round += 1) await at.server().usage.tend();
  assert.deepEqual(await notices(at), [['reached', 'conversations', '2027-01'], ['near', 'turns', '2027-01']]);
  await at.turn('e');
  await inside((own) => ask(own));
  await at.server().usage.tend();
  assert.deepEqual((await notices(at)).slice(2), [['reached', 'turns', '2027-01']]);
  const { body } = (await at.records()).at(-1) as { body: { data?: unknown } };
  assert.deepEqual(body.data, { period: '2027-01', measure: 'turns', used: 5, included: 5, then: 'charge' });
  at.time.now = FEBRUARY;
  await at.server().usage.tend();
  for (const id of ['f', 'g', 'h', 'i']) await at.turn(id);
  await at.server().usage.tend();
  assert.deepEqual((await notices(at)).slice(3), [['near', 'turns', '2027-02']], 'another month, another notice');
});

test('calls are taken until their minutes are used up, and sound in the chat is another measure', async () => {
  const at = await office();
  await at.plan(checkedPlan({ measures: { callMinutes: { included: 2, above: 'stop' } } }), '2027-01');
  const { inside } = at.server();
  await at.entry('voice.sound.used', { what: 'heard', ms: 600_000, channel: 'web' });
  await at.entry('call.time.used', { call: 'a', from: 0, ms: 59_000 });
  assert.equal(await inside(({ limiter }) => limiter.calls(SHOP)), false);
  await at.entry('call.time.used', { call: 'a', from: 59_000, ms: 61_000 });
  at.time.now += 10_000;
  assert.deepEqual([await inside(({ limiter }) => limiter.calls(SHOP)), await inside(({ limiter }) => limiter.voice(SHOP))], [true, false]);
});

test('two servers that give a notice in the same moment leave one, also when customers go on meanwhile', async () => {
  for (let shift = 0; shift < 12; shift += 1) {
    const at = await office();
    await at.plan(checkedPlan({ measures: { turns: { included: 1, above: 'stop' } } }), '2027-01');
    await at.turn('a');
    const other = async (): Promise<void> => {
      for (let wait = 0; wait < shift * 3; wait += 1) await Promise.resolve();
      await at.turn('b');
    };
    await Promise.all([at.server(), at.server(), at.server()].map(({ inside }) => inside((own) => ask(own))).concat(other() as never));
    assert.deepEqual(await notices(at), [['reached', 'turns', '2027-01']], `shift ${shift}`);
  }
});

test('a channel is switched on only with a plan that has it, or without a plan; not when nobody can say which it is', async () => {
  const at = await office();
  const { metering, inside } = at.server();
  await inside((own) => own.mayHave(SHOP, 'voice'));
  await at.plan(checkedPlan({ features: ['whatsapp'] }), '2027-02');
  await inside((own) => own.mayHave(SHOP, 'voice'));
  at.time.now = FEBRUARY;
  await inside((own) => own.mayHave(SHOP, 'whatsapp'));
  await assert.rejects(inside((own) => own.mayHave(SHOP, 'voice')), { code: 'conflict' });
  spied(metering).fail = true;
  await assert.rejects(inside((own) => own.mayHave(SHOP, 'whatsapp')));
});

test('a notice that cannot be written does not undo what was counted', async () => {
  const at = await office();
  await at.plan(checkedPlan(STOP), '2027-01');
  for (let turn = 0; turn < 4; turn += 1) await at.turn(`t-${turn}`);
  const { inside } = at.server();
  await inside(({ meter }) => meter.refresh(SHOP));
  at.failing.left = 0;
  assert.equal(await inside((own) => ask(own)), 'turns');
  assert.deepEqual([at.failing.reached, at.trouble], [true, ['limit of demo-shop']], 'and that it was not written is said');
});

test('while nobody can say which plan it is, nothing is switched on', async () => {
  const at = await office();
  await at.plan(checkedPlan({ features: ['voice'] }), '2027-01');
  const { metering, inside } = at.server();
  await inside(({ mayHave }) => mayHave(SHOP, 'voice'));
  const run = metering.meter.refresh.bind(metering.meter);
  Object.assign(metering.meter, { refresh: async (...args: Parameters<typeof run>) => ({ ...(await run(...args)), complete: false }) });
  await assert.rejects(inside(({ mayHave }) => mayHave(SHOP, 'voice')), { code: 'unavailable' });
});
