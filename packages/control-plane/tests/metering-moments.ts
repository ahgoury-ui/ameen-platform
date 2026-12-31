/** The moments in which a count or an invoice can go wrong, over whichever store is given: a stop at every write, and two servers at once. */
import assert from 'node:assert/strict';
import type { JsonObject } from '@ameen/kernel';
import type { StoreAdapter } from '@ameen/store';
import type { ClosedPeriod } from '../src/metering/meter.js';
import { FEBRUARY, SHOP, back, checkedPlan, office, onlyOne, type Office } from './metering-kit.js';

/** The store as the servers of one deployment have it open, empty and new each time. Without it one in memory. */
export type Open = () => Promise<readonly StoreAdapter[]>;

export const closedOf = (at: Office, scope = SHOP): Promise<readonly ClosedPeriod[]> => at.server().inside(({ meter }) => meter.closed(scope), scope.tenantId);

/** A January with three turns, two calls to models, and a plan. */
export async function january(open?: Open): Promise<Office> {
  const at = await office(await open?.());
  await at.plan(checkedPlan(), '2027-01', { account: 'cust-0042' });
  await at.turn('t-1', { opens: true });
  await at.turn('t-2');
  await at.turn('t-3', { channel: 'whatsapp', opens: true });
  at.called('0.1');
  at.called('0.2');
  return at;
}

/** Whatever happened before: what is true once everything was done. */
export async function allIsWell(at: Office, told: string): Promise<void> {
  const [period, ...more] = await closedOf(at);
  assert.equal(more.length, 0, told);
  assert.deepEqual([period?.period, period?.figures.turns, period?.figures.conversations, period?.figures.messages], ['2027-01', 3, 2, { web: 2, whatsapp: 1 }], told);
  assert.deepEqual(period?.figures.models.map(({ calls, costs }) => [calls, costs]), [[2, { USD: '0.3' }]], `${told}: the calls to models`);
  const { ok, periods } = await at.recount();
  assert.deepEqual([ok, periods.length, periods[0]?.sequence], [true, 1, period?.sequence], told);
  assert.deepEqual(periods[0]?.figures, period?.figures, told);
  const { invoice, state } = onlyOne(await at.invoices(), `invoice, ${told}`);
  assert.deepEqual([state, invoice.total, invoice.customer.account, at.billing.got.size], ['accepted', '10.1', 'cust-0042', 1], told);
  const entries = (await at.onPlatform()).map(({ type, data }) => [type, (data as JsonObject)['invoice'], (data as JsonObject)['to']]);
  const moved = (to: string): unknown[] => ['billing.invoice.moved', invoice.id, to];
  assert.deepEqual(entries, [['billing.invoice.made', invoice.id, undefined], moved('sending'), moved('accepted')], `${told}: each step is on record once`);
  const { items } = (await at.server().inside(async () => at.server().usage.periods(SHOP))) as unknown as { items: { invoice: { state: string } }[] };
  assert.equal(items[0]?.invoice.state, 'accepted', `${told}: the tenant sees it`);
}

/** A server stops at a write of closing a month and sending its invoice, and others go on. `every`: which writes are tried, for a store on which each costs time. */
export async function stopAtEveryWrite(how: 'before' | 'after', open?: Open, every = 1): Promise<void> {
  let write = 0;
  for (let reached = true; reached; write += every) {
    const at = await january(open);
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
}

/** Two servers close the same month and send its invoice while customers go on. `shift`: when the customer comes in between. */
export async function twoAtOnce(shift: number, open?: Open): Promise<void> {
  const at = await january(open);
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
