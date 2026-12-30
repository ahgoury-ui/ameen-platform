/** What is remembered of a decision: no name, no text, nothing sensitive; beside the request, and gone in time. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, cryptoRegistry, type JsonObject, type PolicyRequest } from '@ameen/kernel';
import { FACTS_NAMESPACE, createDecisionFacts, type DecisionFacts } from '../src/index.js';
import { digestOf, named, asked } from './effect-kit.js';
import { DAY, START, fixture, type Fixture } from './fakes.js';

const NAMES = { of: named, all: async (_scope: unknown, id: string) => [digestOf(id), `old-${id}`] };
function kept(f: Fixture, more: Partial<Parameters<typeof createDecisionFacts>[0]> = {}): DecisionFacts {
  return createDecisionFacts({ kv: f.storage.kv, clock: f.clock, crypto: cryptoRegistry, names: NAMES, ...more });
}
const everything = async (f: Fixture, scope = f.shop) => (await f.storage.kv.list(scope, FACTS_NAMESPACE, { limit: 1000 })).items;
const span = { from: START - 90 * DAY, to: START + 2 * DAY, most: 1000 };
const of = (id: string, at = START): PolicyRequest => asked({ total: '10' }, at, { customer: { id, authLevel: 'authenticated' } });

test('what a rule can read is kept by value; a person, a session and an address by digest; a text and what is personal by name only', async () => {
  const f = fixture();
  const facts = kept(f);
  const request = asked({ total: '120.50', items: 3, why: 'late', note: 'ring at 5 Secretstreet', born: '1999-01-01' }, START, { channel: { kind: 'web', address: 'conversation-1' }, context: { mandate: 'secret-mandate' } });
  facts.keep(f.shop, { receiptId: 'rcp_1', request });
  await facts.settled();
  const [entry] = await everything(f);
  const { args, left, context, customer, action } = entry?.value as JsonObject;
  assert.deepEqual([args, left, context], [{ total: '120.50', items: 3, why: 'late' }, ['born', 'note'], ['mandate']]);
  assert.deepEqual([customer, (action as JsonObject)['amount']], [{ id: digestOf('cust-7'), authLevel: 'authenticated' }, 'total']);
  const whole = JSON.stringify(entry);
  for (const secret of ['cust-7', 'sess-1', 'conversation-1', 'Secretstreet', '1999-01-01', 'secret-mandate']) assert.equal(whole.includes(secret), false, secret);
  assert.equal((await facts.read(f.shop, span)).get('rcp_1')?.args['items'], 3);
});

test('an amount that is personal, and one that names the customer, is not kept', async () => {
  const f = fixture();
  const facts = kept(f);
  const slot = { name: 'total', type: 'amount', required: true, description: 'x' } as const;
  for (const [index, more] of [{ classification: 'sensitive' }, { classification: 'personal' }, { bind: 'customer.id' as const }].entries()) facts.keep(f.shop, { receiptId: `rcp_${index}`, request: { ...asked({ total: '777' }, START), action: { ...asked({}, START).action, slots: [{ ...slot, ...more }] } } });
  await facts.settled();
  assert.equal((await everything(f)).length, 3);
  assert.equal(JSON.stringify(await everything(f)).includes('777'), false);
});

test('of several amounts only the quantity of the action is kept by value; another one only under a class that is open to everything else too', async () => {
  const f = fixture();
  const facts = kept(f);
  const slot = (name: string, classification?: string) => ({ name, type: 'amount', required: false, description: 'x', ...(classification === undefined ? {} : { classification }) }) as const;
  const slots = [slot('amount', 'financial'), slot('income', 'financial'), slot('debts', 'sensitive'), slot('fee', 'public'), slot('tip')];
  const request = { ...asked({ amount: '100', income: '7777', debts: '8888', fee: '3', tip: '4' }, START), action: { ...asked({}, START).action, slots } };
  facts.keep(f.shop, { receiptId: 'rcp_1', request });
  await facts.settled();
  const [entry] = await everything(f);
  const { args, left, action } = entry?.value as JsonObject;
  assert.deepEqual([args, left, (action as JsonObject)['amount']], [{ amount: '100', fee: '3', tip: '4' }, ['debts', 'income'], 'amount']);
  assert.equal(/7777|8888/.test(JSON.stringify(entry)), false);
});

test('keeping never waits, never throws and never fails the request; what is lost is missing and told of', async () => {
  const f = fixture();
  const lost: unknown[] = [];
  const facts = kept(f, { onLost: (why) => lost.push(why) });
  f.storage.failing = (call) => call === 'kv.set';
  assert.equal(facts.keep(f.shop, { receiptId: 'rcp_1', request: of('cust-1') }), undefined);
  facts.keep(f.shop, { receiptId: 'rcp_2', request: undefined as never });
  await facts.settled();
  assert.deepEqual([lost.length, (await everything(f)).length], [2, 0]);
  f.storage.failing = undefined;
  for (let index = 0; index < 600; index += 1) facts.keep(f.shop, { receiptId: `rcp_${index}`, request: of('cust-1') });
  await facts.settled();
  assert.equal((await everything(f)).length, 500, 'no queue without an end');
  assert.equal(lost.filter((why) => why === 'too_many_at_once').length, 100);
});

test('only what is wanted is read, and what is not takes no room from it', async () => {
  const f = fixture();
  const facts = kept(f);
  for (let index = 0; index < 5; index += 1) facts.keep(f.shop, { receiptId: `rcp_${index}`, request: of('cust-1') });
  await facts.settled();
  assert.deepEqual([...(await facts.read(f.shop, { ...span, most: 2, wanted: new Set(['rcp_3', 'rcp_4', 'rcp_9']) })).keys()], ['rcp_3', 'rcp_4']);
});

test('facts are gone after 90 days whatever the tenant decided, and earlier by its own rule', async () => {
  const f = fixture();
  const facts = kept(f);
  for (const day of [0, 10, 20]) {
    f.clock.set(START + day * DAY);
    facts.keep(f.shop, { receiptId: `rcp_${day}`, request: of('cust-1', f.clock.now()) });
    await facts.settled();
  }
  assert.equal(await facts.target.purge(f.shop, new Date(START + 10 * DAY).toISOString()), 1, 'older than that moment, and not that moment');
  assert.deepEqual([...(await facts.read(f.shop, { from: START, to: START + 30 * DAY, most: 10 })).keys()].sort(), ['rcp_10', 'rcp_20']);
  f.clock.set(START + 101 * DAY);
  assert.deepEqual((await everything(f)).map(({ key }) => key.split('.').at(-1)), ['rcp_20']);
});

test('an erasure reaches the facts of one person under each of their names, and an answer to them shows no digest', async () => {
  const f = fixture();
  const facts = kept(f);
  const earlier = createDecisionFacts({ kv: f.storage.kv, clock: f.clock, crypto: cryptoRegistry, names: { ...NAMES, of: async (_scope, value) => `old-${value}` } });
  earlier.keep(f.shop, { receiptId: 'rcp_0', request: of('cust-1', START - DAY) });
  for (const [index, id] of ['cust-1', 'cust-2', 'cust-1'].entries()) facts.keep(f.shop, { receiptId: `rcp_${index + 1}`, request: of(id) });
  facts.keep(f.hotel, { receiptId: 'rcp_9', request: of('cust-1') });
  await Promise.all([facts.settled(), earlier.settled()]);
  const given = await facts.source.collect(f.shop, 'cust-1') as JsonObject[];
  assert.equal(given.length, 3);
  assert.deepEqual(given[0]?.['args'], { total: '10' });
  assert.equal(JSON.stringify(given).includes(digestOf('cust-1')), false);
  assert.equal(await facts.source.erase?.(f.shop, 'cust-1'), 3);
  assert.deepEqual((await everything(f)).map(({ key }) => key.split('.').at(-1)), ['rcp_2']);
  assert.equal((await everything(f, f.hotel)).length, 1, 'the same name with another tenant is somebody else');
});

test('facts written while their person was being erased are taken back', async () => {
  const f = fixture();
  const refused = new PlatformError(ErrorCodes.CONFLICT, 'erased since');
  const facts = kept(f, { erasures: { holds: async (_scope, _id, stamp) => (stamp === 'before' ? Promise.reject(refused) : undefined) } });
  facts.keep(f.shop, { receiptId: 'rcp_1', request: of('cust-1'), erasureStamp: 'before' });
  facts.keep(f.shop, { receiptId: 'rcp_2', request: of('cust-1'), erasureStamp: 'after' });
  await facts.settled();
  assert.deepEqual((await everything(f)).map(({ key }) => key.split('.').at(-1)), ['rcp_2']);
});

test('what somebody else wrote there is no fact', async () => {
  const f = fixture();
  await f.storage.kv.set(f.shop, FACTS_NAMESPACE, '20261224.-.rcp_1', { v: 2, at: 'x' });
  assert.equal((await kept(f).read(f.shop, span)).size, 0);
});
