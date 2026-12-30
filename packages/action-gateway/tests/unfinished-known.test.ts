/** A write whose outcome is known, at the moments when that cannot be read or its receipt cannot be written: nothing is guessed, to staff or to the customer. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantScope, type ActionOutcome, type DataSubjectSource, type JsonObject, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { SETTLE_PERMISSION } from '../src/index.js';
import { REFUND, SHOP, START, connected, iso, type Bench } from './fakes.js';

const SARA: Principal = { kind: 'staff', id: 'staff-sara', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: iso(START) };
const inShop = <T>(made: Bench, run: (scope: TenantScope) => Promise<T>): Promise<T> => made.as(SHOP, run);
const unfinished = (made: Bench) => inShop(made, async (scope) => (await made.gateway.unfinished.list(scope)).items);
const code = (run: Promise<unknown>): Promise<string> => run.then(() => 'done', (error: { code: string }) => error.code);
const ofKey = (made: Bench, stage: string): JsonObject[] => made.ledger.receipts.filter((receipt) => (receipt as unknown as JsonObject)['idempotencyKey'] === 'key-kept' && receipt.stage === stage) as unknown as JsonObject[];

/** A refund that was carried out, whose receipt could not be written, in a process that stopped before it tidied up. */
async function carriedOut(): Promise<Bench> {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  made.identity.permissions.set('staff-sara', [SETTLE_PERMISSION]);
  made.ledger.failingReceipt = ({ stage }) => stage === 'execution';
  await (made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' }, idempotencyKey: 'key-kept' }) as Promise<ActionOutcome>).catch(() => undefined);
  made.clock.advance(3 * 60_000);
  return made;
}

test('while the record of a request cannot be read, a write is not taken for one nobody knows the end of: it is not listed as that, and staff cannot record an outcome over the one it had', async () => {
  const made = await carriedOut();
  made.storage.failing = (call, where) => call === 'kv.get' && where === 'actions.requests';
  // Nothing is known at this moment: the list says so by failing, not by a guess.
  assert.notEqual(await code(unfinished(made)), 'done');
  const [id] = (await inShop(made, (scope) => made.storage.kv.list(scope, 'actions.unfinished'))).items.map(({ key }) => key) as [string];
  assert.notEqual(await code(inShop(made, (scope) => made.gateway.unfinished.settle(scope, id, { principal: SARA, carriedOut: false, note: 'Not seen in the order system at 14:02.' }))), 'done');
  assert.deepEqual(ofKey(made, 'execution'), [], 'no receipt says that it failed');
  assert.equal(made.ledger.entries.some(({ type }) => type === 'action.outcome.recorded'), false);
  made.storage.failing = undefined;
  assert.deepEqual((await unfinished(made)).map(({ reason, outcome }) => [reason, outcome]), [['receipt_outstanding', 'executed']]);
  made.ledger.failingReceipt = undefined;
  assert.deepEqual(await unfinished(made), []);
  assert.deepEqual(ofKey(made, 'execution').map((receipt) => receipt['outcome']), ['executed']);
});

test('the customer is given a write whose receipt is outstanding as that, with its outcome, and not as one that was interrupted', async () => {
  const made = await carriedOut();
  const source = made.gateway.personal.find(({ name }) => name === 'unfinished-actions') as DataSubjectSource;
  await unfinished(made);
  const given = (await source.collect(tenantScope('demo-shop'), 'cust-7')) as unknown as JsonObject[];
  assert.deepEqual(given.map((one) => [one['reason'], one['outcome']]), [['receipt_outstanding', 'executed']]);
});
