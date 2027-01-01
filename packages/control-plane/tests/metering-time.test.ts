/** By which time a month is over: no single wrong clock closes one, a tenant of whom nothing comes is closed all the same, and a person can say which day it is. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Tenant } from '@ameen/kernel';
import { FEBRUARY, HOUR, JANUARY, SHOP, back, checkedPlan, office, type Office } from './metering-kit.js';
import { closedOf } from './metering-moments.js';

const DAY = 24 * HOUR;
/** Thirteen months too far. */
const WRONG = Date.parse('2028-02-20T10:00:00.000Z');
const BY = { kind: 'staff', id: 'operator-one' } as const;
const months = async (at: Office): Promise<string[]> => (await closedOf(at)).map(({ period }) => period);
const doubts = async (at: Office): Promise<unknown[]> => (await at.onPlatform('metering.time.doubted')).map(({ data }) => (data as JsonObject)['day']);

/** A January with a plan and a turn, and one round in it, on a platform that is no longer new. From here on the clock is what the test says. */
async function begun(): Promise<Office> {
  const at = await office();
  await at.passed();
  at.jumped = true;
  await at.plan(checkedPlan(), '2027-01');
  await at.turn('t-1', { opens: true });
  await at.server().usage.tend();
  return at;
}

test('a server whose clock is thirteen months ahead closes nothing, removes nothing and makes no invoice; the operator is told once a day, and the month is closed at its time', async () => {
  const at = await begun();
  at.time.now = WRONG;
  at.keepsMonths = 12;
  for (let round = 0; round < 3; round += 1) await Promise.all([at.server().usage.tend(), at.server().usage.tend()]);
  assert.deepEqual([await months(at), (await at.invoices()).length, await doubts(at)], [[], 0, ['2027-01-20']]);
  assert.deepEqual([...new Set(at.trouble)], ['the clock'], 'in the log it is said in every round');
  assert.deepEqual(await at.server().metering.time.view(), { kept: '2027-01-20T10:00:00.000Z', doubted: '2028-02-20T10:00:00.000Z' });
  // Another server, whose clock is right, goes on, and the wrong one comes in between.
  for (let now = JANUARY + 2 * DAY; now < FEBRUARY; now += 2 * DAY) {
    at.time.now = now;
    await at.server().usage.tend();
    at.time.now = WRONG;
    await at.server().usage.tend();
  }
  assert.deepEqual([await months(at), new Set(await doubts(at)).size, (await doubts(at)).length], [[], 6, 6]);
  at.time.now = FEBRUARY;
  await at.server().usage.tend();
  assert.deepEqual([await months(at), (await at.invoices()).map(({ invoice }) => invoice.period)], [['2027-01'], ['2027-01']]);
  at.time.now = WRONG;
  await at.server().usage.tend();
  assert.equal((await at.invoices()).length, 1, 'and none is removed as too old');
});

test('what a clock may be ahead is three days: a month is closed by the time that was kept, however often the same clock is read', async () => {
  const at = await begun();
  at.time.now = JANUARY + 3 * DAY + 1;
  for (let round = 0; round < 5; round += 1) await at.server().usage.tend();
  assert.equal((await at.server().metering.time.view()).kept, '2027-01-20T10:00:00.000Z');
  at.time.now = JANUARY + 3 * DAY;
  await at.server().usage.tend();
  assert.equal((await at.server().metering.time.view()).kept, '2027-01-23T10:00:00.000Z');
});

test('a tenant of whom nothing comes any more is closed by the rounds alone', async () => {
  const at = await begun();
  for (let now = JANUARY; now <= FEBRUARY + DAY; now += DAY) {
    at.time.now = now;
    await at.server().usage.tend();
  }
  assert.deepEqual([await months(at), at.trouble], [['2027-01'], []]);
});

test('a tenant that is settled for good on a server with a wrong clock has its own month closed, and not a year of them', async () => {
  const at = await begun();
  at.time.now = WRONG;
  await at.server().usage.settle(at.tenants['demo-shop'] as Tenant);
  assert.deepEqual([await months(at), (await at.invoices()).length], [['2027-01'], 1]);
});

test('after a long time without a server a person says which day it is; only the day that the server has itself, and it is on record', async () => {
  const at = await begun();
  at.time.now = Date.parse('2027-02-20T10:00:00.000Z');
  await at.server().usage.tend();
  assert.deepEqual(await months(at), []);
  const { time } = at.server().metering;
  for (const wrong of ['2027-02-18', '2027-03-01', '2028-02-20']) await assert.rejects(time.confirm(wrong, BY, 'we were away'), { code: 'conflict' }, wrong);
  for (const wrong of ['today', '2027-2-20', '2027-13-45']) await assert.rejects(time.confirm(wrong, BY, 'we were away'), { code: 'validation_failed' }, wrong);
  assert.deepEqual([await at.onPlatform('metering.time.confirmed'), (await time.view()).kept], [[], '2027-01-20T10:00:00.000Z']);
  await time.confirm('2027-02-21', BY, 'we were away');
  assert.deepEqual((await at.onPlatform('metering.time.confirmed')).map(({ actor, data }) => [(actor as JsonObject)['id'], data]), [['operator-one', { from: '2027-01-20T10:00:00.000Z', to: '2027-02-20T10:00:00.000Z', reason: 'we were away' }]]);
  assert.deepEqual(await time.view(), { kept: '2027-02-20T10:00:00.000Z', doubted: null });
  await at.server().usage.tend();
  assert.deepEqual(await months(at), ['2027-01']);
});

test('the operator is told once, at whichever write a server stops', async () => {
  for (const how of ['before', 'after'] as const) {
    for (let [write, reached] = [0, true]; reached; write += 1) {
      const at = await begun();
      at.time.now = WRONG;
      Object.assign(at.failing, { left: write, how, reached: false });
      await at.server().metering.time.round().catch(() => undefined);
      reached = at.failing.reached;
      back(at, 0);
      for (let round = 0; round < 2; round += 1) await at.server().metering.time.round();
      assert.equal((await doubts(at)).length, 1, `${how} write ${write}`);
    }
  }
});

test('the repair of the guide: where months were closed wrongly, a plan that turns nobody away, from the month that is open, lets customers in again, and what is closed stays', async () => {
  const at = await office();
  const stop = checkedPlan({ measures: { turns: { included: 2, above: 'stop' } } });
  await at.plan(stop, '2027-01');
  await at.server().inside(({ meter }) => meter.close(SHOP, { overBy: WRONG }));
  const closed = await months(at);
  assert.deepEqual([closed.length, closed[0]], [13, '2028-01']);
  for (const id of ['t-1', 't-2']) await at.turn(id);
  const asked = () => at.server().inside(({ limiter }) => limiter.turn(SHOP, { newConversation: false }));
  assert.equal(await asked(), 'turns', 'everything counts in the one month that is open');
  await at.plan(checkedPlan({ measures: {} }), '2028-02');
  assert.equal(await asked(), undefined);
  assert.deepEqual(await months(at), closed);
  assert.equal((await at.recount()).ok, true);
});

/** A tenant that had a January, and a platform that kept no time yet: a new version, or a store that forgets. */
async function first(acted?: 'staff' | 'system'): Promise<Office> {
  const at = await office();
  at.jumped = true;
  await at.plan(checkedPlan(), '2027-01');
  await at.turn('t-1', { opens: true });
  if (acted) await at.acted(acted);
  return at;
}

test('the very first round on a wrong clock closes nothing, whether anybody did something before or not', async () => {
  for (const acted of [undefined, 'staff', 'system'] as const) {
    const at = await first(acted);
    at.time.now = WRONG;
    // What a server writes when it starts has its own wrong time, and is no second witness.
    await at.acted('system');
    for (let round = 0; round < 3; round += 1) await at.server().usage.tend();
    assert.deepEqual([await months(at), (await at.invoices()).length], [[], 0], String(acted));
    // The clock is set right: nothing is closed that is not over, and the wrong one is not believed when it comes back.
    at.time.now = JANUARY + HOUR;
    await at.server().usage.tend();
    assert.equal((await at.server().metering.time.view()).kept, '2027-01-20T11:00:00.000Z', String(acted));
    for (let now = JANUARY; now < JANUARY + 2 * DAY; now += 6 * HOUR) {
      at.time.now = now;
      await at.server().usage.tend();
      at.time.now = WRONG;
      await at.server().usage.tend();
    }
    assert.deepEqual(await months(at), [], String(acted));
    for (const day of [3, 5, 7, 9, 11]) {
      at.time.now = JANUARY + day * DAY;
      await at.server().usage.tend();
    }
    at.time.now = FEBRUARY;
    await at.server().usage.tend();
    assert.deepEqual(await months(at), ['2027-01'], String(acted));
  }
});

test('a clock that stays wrong is not believed after its first day either, when a person did something at the platform before', async () => {
  const at = await first('staff');
  for (let round = 0; round < 5; round += 1) {
    at.time.now = WRONG + round * DAY;
    await at.acted('system');
    await at.server().usage.tend();
  }
  assert.deepEqual([await months(at), (await doubts(at)).length, await at.server().metering.time.view()], [[], 1, { kept: '2027-01-20T10:00:00.000Z', doubted: '2028-02-20T10:00:00.000Z' }]);
});

test('on a new platform a month is closed once the first time has gone on for a day', async () => {
  const at = await first();
  at.time.now = FEBRUARY;
  await at.server().usage.tend();
  at.time.now = FEBRUARY + 23 * HOUR;
  await at.server().usage.tend();
  assert.deepEqual(await months(at), []);
  at.time.now = FEBRUARY + 24 * HOUR;
  await at.server().usage.tend();
  assert.deepEqual([await months(at), at.trouble], [['2027-01'], []]);
});

test('a tenant that is settled for good on the first day of a platform has its month closed', async () => {
  const at = await first();
  await at.server().usage.tend();
  await at.server().usage.settle(at.tenants['demo-shop'] as Tenant);
  assert.deepEqual([await months(at), (await at.invoices()).length], [['2027-01'], 1]);
});

test('a time that was kept from a wrong clock is set right by a person as well, and from then on the wrong clock is not believed', async () => {
  const at = await office();
  at.jumped = true;
  at.time.now = WRONG;
  await at.server().usage.tend();
  at.time.now = JANUARY;
  await at.turn('t-1');
  const { time } = at.server().metering;
  await time.confirm('2027-01-20', BY, 'the first server had a wrong clock');
  at.time.now = WRONG;
  await at.server().usage.tend();
  assert.deepEqual([(await time.view()).kept, await months(at)], ['2027-01-20T10:00:00.000Z', []]);
});
