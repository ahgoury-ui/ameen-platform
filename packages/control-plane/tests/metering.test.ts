/** The count of a tenant beside its ledger: whatever stops, however many servers count, and whatever comes late, each thing is counted once, and a month that was closed stays as it is. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformScope, type JsonObject } from '@ameen/kernel';
import type { ClosedPeriod } from '../src/metering/meter.js';
import { FEBRUARY, HOTEL, JANUARY, MINUTE, SHOP, back, checkedPlan, office, onlyOne, type Office } from './metering-kit.js';

const closedOf = (at: Office, scope = SHOP): Promise<readonly ClosedPeriod[]> => at.server().inside(({ meter }) => meter.closed(scope), scope.tenantId);

/** A January with three turns, two calls to models, and a plan. */
async function january(): Promise<Office> {
  const at = await office();
  await at.plan(checkedPlan(), '2027-01', { account: 'cust-0042' });
  await at.turn('t-1', { opens: true });
  await at.turn('t-2');
  await at.turn('t-3', { channel: 'whatsapp', opens: true });
  at.called('0.1');
  at.called('0.2');
  return at;
}

/** Whatever happened before: what is true once everything was done. */
async function allIsWell(at: Office, told: string): Promise<void> {
  const [period, ...more] = await closedOf(at);
  assert.equal(more.length, 0, told);
  assert.deepEqual([period?.period, period?.figures.turns, period?.figures.conversations, period?.figures.messages], ['2027-01', 3, 2, { web: 2, whatsapp: 1 }], told);
  assert.deepEqual(period?.figures.models.map(({ calls, costs }) => [calls, costs]), [[2, { USD: '0.3' }]], `${told}: the calls to models`);
  const { ok, periods } = await at.recount();
  assert.deepEqual([ok, periods.length, periods[0]?.sequence], [true, 1, period?.sequence], told);
  assert.deepEqual(periods[0]?.figures, period?.figures, told);
  const { invoice, state } = onlyOne(await at.invoices(), `invoice, ${told}`);
  assert.deepEqual([state, invoice.total, invoice.customer.account, at.billing.got.size], ['accepted', '10.1', 'cust-0042', 1], told);
  const made = at.platformLedger.filter(({ type }) => type === 'billing.invoice.made').map(({ data }) => (data as JsonObject)['invoice']);
  assert.ok(made.length >= 1 && made.every((id) => id === invoice.id), `${told}: ${made.length} entries`);
  assert.ok(at.platformLedger.some(({ type, data }) => type === 'billing.invoice.moved' && (data as JsonObject)['to'] === 'accepted'), `${told}: what became of it is on record`);
  const { items } = (await at.server().inside(async () => at.server().usage.periods(SHOP))) as unknown as { items: { invoice: { state: string } }[] };
  assert.equal(items[0]?.invoice.state, 'accepted', `${told}: the tenant sees it`);
}

for (const how of ['before', 'after'] as const) {
  test(`a server that stops at any write of closing a month and sending its invoice, ${how} it was written: another goes on, and nothing is twice or lost`, async () => {
    let write = 0;
    for (let reached = true; reached; write += 1) {
      const at = await january();
      at.time.now = FEBRUARY;
      Object.assign(at.failing, { left: write, how });
      await at.server().usage.tend().catch(() => undefined);
      reached = at.failing.reached;
      back(at);
      // What it left is taken up by another server, and a round that finds nothing to do does nothing.
      for (let round = 0; round < 2; round += 1) {
        await at.server().usage.tend();
        back(at);
      }
      await allIsWell(at, `stopped at write ${write}`);
    }
    assert.ok(write > 10, `only ${write} writes`);
  });
}

test('two servers close the same month and send the same invoice while customers go on', async () => {
  for (let shift = 0; shift < 12; shift += 1) {
    const at = await january();
    at.time.now = FEBRUARY;
    const late = async (): Promise<void> => {
      for (let wait = 0; wait < shift * 5; wait += 1) await Promise.resolve();
      await at.turn('t-february', { opens: true });
    };
    await Promise.all([at.server().usage.tend(), at.server().usage.tend(), late()]);
    for (let round = 0; round < 2; round += 1) {
      back(at);
      await at.server().usage.tend();
    }
    await allIsWell(at, `shift ${shift}`);
    const { state } = await at.server().inside(({ meter }) => meter.refresh(SHOP));
    assert.equal(state.months['2027-02']?.turns, 1, 'and the turn that came in between is in the next month');
    assert.deepEqual(at.trouble, []);
  }
});

test('what comes after a month was closed changes the next one, which says so; also when it takes back what was counted', async () => {
  const at = await january();
  const { inside, usage } = at.server();
  await at.server().inside(({ meter }) => meter.refresh(SHOP));
  at.time.now = FEBRUARY;
  await usage.tend();
  const before = await closedOf(at);
  // A server that was slow says that a turn of January was taken up again. The one that counts has not seen that turn itself.
  await at.entry('runtime.turn.resumed', { requestId: 't-3', startedAt: new Date(JANUARY).toISOString() });
  const { state } = await inside(({ meter }) => meter.refresh(SHOP));
  assert.deepEqual([state.months['2027-02']?.turns, state.months['2027-02']?.messages, state.months['2027-02']?.late], [-1, { whatsapp: -1 }, 1]);
  await at.turn('t-3', { channel: 'whatsapp', opens: true });
  for (let turn = 0; turn < 4; turn += 1) await at.turn(`f-${turn}`);
  at.time.now = Date.parse('2027-03-01T02:00:00.000Z');
  await at.server().usage.tend();
  const [february, ...rest] = await closedOf(at);
  assert.deepEqual(rest, before, 'a month that was closed is as it was');
  assert.deepEqual([february?.figures.turns, february?.figures.late, (await at.recount()).ok], [3, 1, true]);
  // Four turns less the one that was charged in January: the tenant has it back.
  assert.deepEqual((await at.invoices()).map(({ invoice }) => invoice.total).sort(), ['10.1', '10.1']);
});

test('a month is closed an hour after it is over, not before; one without anything in it is closed too', async () => {
  const at = await january();
  at.time.now = Date.parse('2027-02-01T00:59:00.000Z');
  await at.server().usage.tend();
  assert.equal((await closedOf(at)).length, 0);
  at.time.now += 2 * MINUTE;
  await at.server().usage.tend();
  assert.equal((await closedOf(at)).length, 1);
  // Nobody was there for two months.
  at.time.now = Date.parse('2027-04-02T00:00:00.000Z');
  await at.server().usage.tend();
  assert.deepEqual((await closedOf(at)).map(({ period, figures }) => [period, figures.turns]), [['2027-03', 0], ['2027-02', 0], ['2027-01', 3]]);
  assert.equal((await at.recount()).ok, true);
});

test('each tenant is counted alone, one out of service too, and one in trouble does not keep the others from it', async () => {
  const at = await january();
  await at.turn('h-1', { opens: true }, 'demo-hotel');
  at.time.now = FEBRUARY;
  const { usage, metering } = at.server();
  const { close } = metering.meter;
  Object.assign(metering.meter, { close: async (...args: Parameters<typeof close>) => (args[0].tenantId === 'demo-hotel' ? Promise.reject(new Error('damaged')) : close.apply(metering.meter, args)) });
  await usage.tend();
  assert.deepEqual(at.trouble, ['tenant demo-hotel']);
  assert.equal((await closedOf(at)).length, 1);
  await at.store.platform.tenants.put(platformScope(), { ...at.tenants['demo-hotel'], status: 'suspended' } as never, {});
  await at.server().usage.tend();
  const [hotel] = await closedOf(at, HOTEL);
  assert.deepEqual([hotel?.figures.turns, hotel?.set], [1, null]);
  assert.equal((await at.invoices()).length, 1, 'without a plan there is nothing to pay');
});

test('a count that was lost is made again from the ledger', async () => {
  const at = await january();
  const { inside } = at.server();
  const { state } = await inside(({ meter }) => meter.refresh(SHOP));
  await inside(() => at.store.storage.documents.delete(SHOP, 'control.metering', 'count'));
  assert.deepEqual((await inside(({ meter }) => meter.refresh(SHOP))).state, state);
});

test('a ledger that lost its end and grew again is counted as it is, and what is closed stays closed', async () => {
  const at = await january();
  at.time.now = FEBRUARY;
  await at.server().usage.tend();
  const before = await closedOf(at);
  for (const id of ['f-1', 'f-2', 'f-3']) await at.turn(id);
  await at.server().usage.tend();
  // As many records again as were lost: by its length nobody could tell.
  const { sequence = 0 } = before[0] ?? {};
  await at.loses(4, async () => {
    await at.turn('g-1');
    await at.entry('something.else', {});
    await at.entry('something.else', {});
  });
  const { state } = await at.server().inside(({ meter }) => meter.refresh(SHOP));
  assert.equal(state.months['2027-02']?.turns, 1);
  at.time.now = Date.parse('2027-03-01T02:00:00.000Z');
  await at.server().usage.tend();
  assert.deepEqual((await closedOf(at)).slice(1), before);
  assert.equal((await at.recount()).ok, true, 'what is stated is what the ledger holds');
  // The statement itself is lost, and a turn before it: the month is stated again, and what was closed and charged stays.
  await at.loses((await at.records()).length - sequence + 3, async () => undefined);
  await at.server().usage.tend();
  const again = (await at.recount()).periods.find(({ period }) => period === '2027-01');
  assert.ok(again && again.figures.turns < 3);
  assert.deepEqual((await closedOf(at)).at(-1), before[0]);
  assert.equal((await at.invoices()).filter(({ invoice }) => invoice.period === '2027-01').length, 1);
});
