/** An invoice on its way: what is not known is said so, nothing is charged twice, and what a person says of it is on record. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformScope, type BillingPort, type JsonObject, type Tenant } from '@ameen/kernel';
import { createDocumentBilling } from '../../server/src/billing.js';
import type { Invoice } from '../src/metering/invoices.js';
import { INVOICE, holdsThePort } from './billing-port.js';
import { FEBRUARY, HOUR, MINUTE, SHOP, checkedPlan, office, onlyOne, standIn, type Office } from './metering-kit.js';

const BY = { kind: 'staff', id: 'operator-one' } as const;
/** A closed January with a plan, and the invoice after one round. */
async function sent(billing?: (at: Office) => BillingPort): Promise<{ readonly at: Office; readonly round: (after?: number) => Promise<Invoice> }> {
  const at = await office();
  await at.plan(checkedPlan(), '2027-01');
  await at.turn('t-1', { opens: true });
  at.time.now = FEBRUARY;
  const own = billing?.(at);
  const round = async (after = 0): Promise<Invoice> => {
    at.time.now += after;
    await at.server(own).usage.tend();
    return onlyOne(await at.invoices(), 'invoice');
  };
  return { at, round };
}
const steps = (at: Office): unknown[] => at.platformLedger.filter(({ type }) => type === 'billing.invoice.moved').map(({ data }) => (data as JsonObject)['to']);

test('the way out that is there, and the one of the tests, hold what the port asks for', async () => {
  await holdsThePort(createDocumentBilling());
  const other = standIn();
  await holdsThePort(other, () => [...other.got.keys()]);
  assert.equal(INVOICE.total, '10');
});

test('one that arrived although nobody heard so is looked up and not sent again, and not before the time of a server is over', async () => {
  const { at, round } = await sent();
  at.billing.after = () => {
    throw new Error('the connection ended');
  };
  assert.equal((await round()).state, 'sending');
  assert.equal(at.trouble.length, 1);
  assert.equal((await round(9 * MINUTE)).state, 'sending');
  assert.deepEqual([at.billing.calls, at.billing.looked], [1, 0], 'whoever is sending it may still be at it');
  assert.equal((await round(2 * MINUTE)).state, 'accepted');
  assert.deepEqual([at.billing.calls, at.billing.looked, at.billing.got.size], [1, 1, 1]);
});

test('one that never arrived is sent again under the same id', async () => {
  const { at, round } = await sent();
  at.billing.before = () => {
    throw new Error('nobody is there');
  };
  await round();
  at.billing.before = () => undefined;
  assert.equal((await round(11 * MINUTE)).state, 'accepted');
  assert.deepEqual([at.billing.calls, at.billing.looked, at.billing.got.size], [2, 1, 1]);
  assert.deepEqual(steps(at), ['sending', 'accepted']);
});

test('"not known" is kept and shown as that, and it is asked again until there is an answer', async () => {
  const { at, round } = await sent();
  at.billing.says = 'not_known';
  assert.equal((await round()).state, 'not_known');
  const { items } = (await at.server().inside(async () => at.server().usage.periods(SHOP))) as unknown as { items: { invoice: { state: string } }[] };
  assert.equal(items[0]?.invoice.state, 'not_known');
  await round(MINUTE);
  assert.equal(at.billing.looked, 0, 'not in every round');
  at.billing.says = 'paid';
  assert.equal((await round(HOUR)).state, 'paid');
  await round(5 * HOUR);
  assert.deepEqual([at.billing.calls, at.billing.looked], [1, 1], 'and one that is settled is left alone');
});

test('an invoice that lies ready is what a person says of it, with the reason; not one that is on its way, and nothing else than an outcome', async () => {
  const { at, round } = await sent(() => createDocumentBilling());
  const { invoice, state } = await round();
  assert.equal(state, 'ready');
  const { invoices } = at.server(createDocumentBilling()).usage;
  assert.equal((await invoices.say(invoice.id, 'paid', BY, 'came by bank')).state, 'paid');
  assert.deepEqual(at.platformLedger.at(-1), { ...at.platformLedger.at(-1), type: 'billing.invoice.moved', actor: BY, data: { invoice: invoice.id, tenantId: 'demo-shop', from: 'ready', to: 'paid', reason: 'came by bank' } });
  assert.equal((await round(2 * HOUR)).state, 'paid', 'and nobody changes it afterwards');
  for (const wrong of ['ready', 'made', 'sending', 'gone']) await assert.rejects(invoices.say(invoice.id, wrong, BY, 'x'), { code: 'validation_failed' }, wrong);
  await assert.rejects(invoices.say('inv-other', 'paid', BY, 'x'), { code: 'not_found' });

  const slow = await sent();
  slow.at.billing.after = () => {
    throw new Error('the connection ended');
  };
  const { invoice: { id } } = await slow.round();
  await assert.rejects(slow.at.server().usage.invoices.say(id, 'paid', BY, 'x'), { code: 'conflict' });
});

test('the invoice of a tenant that is gone goes on, and the next one with its id is told nothing of it', async () => {
  const { at, round } = await sent();
  at.billing.says = 'not_known';
  await round();
  const next = { ...at.tenants['demo-shop'], createdAt: new Date(at.time.now).toISOString() } as Tenant;
  const { tenants } = at.store.platform;
  const deleted = await tenants.put(platformScope(), { ...next, status: 'deleted' }, {});
  await tenants.erase(platformScope(), next.id, { ifVersion: deleted });
  assert.equal((await round(MINUTE)).state, 'not_known', 'the invoice is still there when the tenant is not');
  await tenants.put(platformScope(), next, { ifVersion: 0 });
  at.billing.says = 'paid';
  assert.equal((await round(HOUR)).state, 'paid');
  assert.equal(await at.server().inside(() => at.store.storage.documents.get(SHOP, 'control.metering', 'invoice:2027-01')), undefined);
});

test('a tenant that is erased has its last month closed and its invoice made before its ledger goes', async () => {
  const at = await office();
  await at.plan(checkedPlan(), '2027-01');
  for (const id of ['t-1', 't-2', 't-3']) await at.turn(id);
  await at.server().usage.settle(at.tenants['demo-shop'] as never);
  const { invoice, figures, closing } = onlyOne(await at.invoices(), 'invoice');
  assert.deepEqual([invoice.period, invoice.total, figures.turns], ['2027-01', '10.1', 3]);
  const statement = (await at.records()).find(({ sequence }) => sequence === closing.sequence);
  assert.deepEqual([statement?.body['type'], statement?.hash], ['metering.period.closed', closing.hash], 'the invoice names the signed statement it was made of');
  await at.server().usage.settle(at.tenants['demo-shop'] as never);
  assert.equal((await at.invoices()).length, 1);
  assert.equal((await at.recount()).ok, true);
});
