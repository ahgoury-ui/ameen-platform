/** What every way out for invoices has to hold, whoever is behind it. An adapter that is built later runs the same. */
import assert from 'node:assert/strict';
import { platformScope, type BillingInvoice, type BillingPort, type BillingState } from '@ameen/kernel';

export const INVOICE: BillingInvoice = {
  id: 'inv-abc', customer: { key: 'demo-shop', name: 'demo-shop', account: 'cust-0042' }, period: '2027-01', currency: 'XTS',
  lines: [{ what: 'fee', used: 1, included: 0, above: 1, price: '10', amount: '10' }], total: '10',
};
const STATES: readonly BillingState[] = ['ready', 'accepted', 'paid', 'refused', 'not_known'];

/** `arrived`: which invoices came, as the other side counts them; nothing for one that sends none. */
export async function holdsThePort(port: BillingPort, arrived?: () => readonly string[]): Promise<void> {
  assert.equal(await port.lookUp(platformScope(), 'inv-nobody-sent'), 'not_known', 'of what never came nothing is known');
  const first = await port.send(platformScope(), INVOICE);
  assert.ok(STATES.includes(first));
  assert.equal(await port.send(platformScope(), INVOICE), first, 'the same once more says how the first one stands');
  assert.equal(port.sends, first !== 'ready');
  if (arrived) {
    assert.deepEqual(arrived(), [INVOICE.id], 'twice with one id is once');
    assert.equal(await port.lookUp(platformScope(), INVOICE.id), first);
  }
}
