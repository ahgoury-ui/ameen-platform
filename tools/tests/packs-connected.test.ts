/**
 * The packs of this repository for tenants that connect their own systems: the templates in
 * `connections/` through the real action gateway against a system with names of its own, and
 * hooks for tenants that have the pack and tenants that do not.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ActionBinding, ConnectorDef, JsonObject, JsonValue } from '@ameen/kernel';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import type { ConnectionDoc } from '@ameen/packs';
import { PACKS, TENANTS, loader, world, type PackId } from './packs-world.js';

const PERSONAL = { phone: '+00 000 000 417', email: 'noor.sample@mail.example' };
/** What the systems answer, by the end of the path. The names are theirs and not those of the packs. */
const ANSWERS: Readonly<Record<string, JsonValue>> = {
  '/accounts': { currency: 'AED', internal_note: 'only-for-staff', accounts: [{ label: 'Everyday Current', account_number: '000000771234', linked_account_id: 'XD00000000000000771235', available: 10 }, { label: 'Goal Savings', accountNumber: '000000775678', account_id: '000000775679' }] },
  '/transactions': { currency: 'AED', transactions: [{ merchant: 'Demo Market', amount: -5, account_number: '000000771234', card_number: '0000000077124321' }] },
  '/cards': { cards: [{ label: 'Demo Classic', pan: '0000000077124321' }, { label: 'Demo Journey', card_number: '0000000077128765' }] },
  '/beneficiaries': { beneficiaries: [{ beneficiary: 'Omar Sample', iban_or_account: 'XD00000000000000779001' }, { beneficiary: 'Layla Sample', iban: 'XD00000000000000779002', beneficiary_account_id: '000000779003' }] },
  '/finances': { currency: 'AED', finances: [{ product: 'Demo Auto Finance', account_number: '000000771234' }], applications: [] },
  '/customers/cust-7': { customer: { full_name: 'Noor Sample', ...PERSONAL, customer_since: '2021-04-11', national_number: '000-0000-771' } },
  '/invoice': { order: 'ds-1001', total: 5, currency: 'AED', lines: [], paid_with: { scheme: 'Demo Card', card_number: '0000000077124321' }, card_number: '0000000077124321' },
  '/folio': { booking: 'DH-50721', room_number: '0771', currency: 'AED', total: 5, lines: [], card_on_file: { scheme: 'Demo Card', card_number: '0000000077124321', pan: '0000000077124321' } },
};
const answer = async ({ url }: TransportRequest): Promise<TransportReply> => {
  const { pathname } = new URL(url);
  const found = Object.entries(ANSWERS).find(([end]) => pathname.endsWith(end))?.[1] ?? { status: 'done', reference: 'R-1' };
  return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(found)) };
};

const connectorOf = (connection: ConnectionDoc): ConnectorDef => ({ id: connection.id, kind: connection.kind, displayName: connection.id, region: 'local', location: 'https://system.example/api', readOnly: false, enabled: true, settings: { operations: connection.operations } });
/** What a tenant makes of a template. The guide says so. */
const bindingOf = (connection: ConnectionDoc, { actionId, operation, argumentMapping, resultMapping, resultMasking }: ConnectionDoc['bindings'][number]): ActionBinding =>
  ({ actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: connection.id, operation }, argumentMapping, resultMapping, approval: { state: 'pending' }, secrets: {}, ...(resultMasking ? { settings: { resultMasking } } : {}) }) as unknown as ActionBinding;

const READS: Readonly<Record<PackId, Readonly<Record<string, JsonObject>>>> = {
  bank: { 'accounts.get_balance': { account: 'all' }, 'accounts.list_transactions': {}, 'cards.list_cards': {}, 'payments.list_beneficiaries': {}, 'financing.get_finance_status': {}, 'servicing.get_profile': {} },
  generic: { 'orders.get_invoice': { order: 'ds-1001' } },
  hospitality: { 'billing.get_folio': {} },
};

for (const id of Object.keys(TENANTS) as PackId[]) {
  test(`${id}: with the pack's template, no number of the tenant's system leaves in full`, async (t) => {
    const w = await world(t, [id], 'live', answer);
    const tenant = TENANTS[id];
    const [connection] = w.loaded[0]?.content.connections ?? [];
    assert.ok(connection);
    await w.connect(tenant, connectorOf(connection));
    // Every binding of the template is one the gateway takes.
    for (const binding of connection.bindings) await w.bind(tenant, bindingOf(connection, binding));
    const results: Record<string, any> = {};
    for (const [actionId, args] of Object.entries(READS[id])) {
      const outcome = await w.request(tenant, actionId, args);
      assert.ok(outcome.status === 'executed', `${actionId} ${JSON.stringify(outcome)}`);
      const text = JSON.stringify(outcome.result);
      // Every number in the answers above holds 77, and shows at most its last four characters.
      assert.doesNotMatch(text, /77/, `${actionId}: ${text}`);
      for (const value of [...Object.values(PERSONAL), 'only-for-staff']) assert.equal(text.includes(value), false, `${actionId}: ${text}`);
      results[actionId] = outcome.result;
    }
    if (id === 'bank') {
      assert.match(results['accounts.get_balance'].accounts[0].account_number, /1234$/);
      assert.equal(results['servicing.get_profile'].fullName, 'Noor Sample');
      assert.match(results['servicing.get_profile'].phone, /417$/);
      assert.deepEqual(Object.keys(results['servicing.get_profile']).sort(), ['customerSince', 'email', 'fullName', 'phone']);
    } else assert.match(JSON.stringify(results), /"cardNumber":"[^"]*4321"/);
  });
}

test('a hook runs for a tenant that has its pack, and is not there for one that has not', async (t) => {
  const w = await world(t, ['bank', 'generic']);
  const binding = (actionId: string): ActionBinding => ({ actionId, version: '1', source: 'tenant', target: { kind: 'pack', ref: 'bank.zakat-threshold' }, argumentMapping: [], resultMapping: [], approval: { state: 'pending' }, secrets: {} });
  await w.bind('demo-shop', binding('business-info.get_about'));
  const refused = await w.request('demo-shop', 'business-info.get_about', {});
  assert.ok(refused.status === 'failed' && refused.error.code === 'binding_missing', JSON.stringify(refused));
  await w.bind('demo-bank', binding('servicing.get_help'));
  const outcome = await w.request('demo-bank', 'servicing.get_help', {});
  assert.ok(outcome.status === 'executed' && (outcome.result as { threshold: number }).threshold === 21250, JSON.stringify(outcome));
});

test('money that moves is of high risk, also between the accounts of one customer', async () => {
  const { content } = await loader.load(join(PACKS, 'bank'));
  for (const id of ['payments.internal_transfer', 'payments.domestic_transfer', 'payments.international_transfer', 'payments.pay_bill']) {
    const action = content.actions.find((found) => found.id === id);
    assert.deepEqual([action?.riskTier, action?.confirmation, action?.minStrategyLevel], ['high', 'always', 'L3'], id);
  }
});
