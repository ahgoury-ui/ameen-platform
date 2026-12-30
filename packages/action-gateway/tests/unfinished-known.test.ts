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

/** The process stops while the system works: nothing after the call is ever run. */
async function cutOff(made: Bench, key: string): Promise<void> {
  await new Promise<void>((reached) => {
    made.system.instead = () => {
      reached();
      return new Promise(() => undefined);
    };
    void (made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' }, idempotencyKey: key }) as Promise<ActionOutcome>).catch(() => undefined);
  });
  made.system.instead = undefined;
}

test('one request record that is damaged does not hide the list: that write is shown as one whose outcome cannot be read, the others as they are, and only its own recording is refused', async () => {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  made.identity.permissions.set('staff-sara', [SETTLE_PERMISSION]);
  const keys: string[] = [];
  for (const key of ['key-1', 'key-bad', 'key-2']) {
    await cutOff(made, key);
    const held = (await inShop(made, (scope) => made.storage.kv.list(scope, 'actions.unfinished'))).items.map((item) => item.key);
    keys.push(held.find((one) => !keys.includes(one)) as string);
  }
  made.clock.advance(3 * 60_000);
  const bad = keys[1] as string;
  // The record of the second request is no longer one: somebody wrote over it, or it was stored half.
  await inShop(made, (scope) => made.storage.kv.set(scope, 'actions.requests', bad, { requestId: 7 }));
  const listed = await unfinished(made);
  assert.deepEqual(listed.map(({ id, reason }) => [keys.indexOf(id), reason]).sort(), [[0, 'interrupted'], [1, 'request_unreadable'], [2, 'interrupted']]);
  // What the customer is given says the same, and no more than is known.
  const source = made.gateway.personal.find(({ name }) => name === 'unfinished-actions') as DataSubjectSource;
  const given = (await source.collect(tenantScope('demo-shop'), 'cust-7')) as unknown as JsonObject[];
  assert.deepEqual(given.map((one) => [keys.indexOf(String(one['id'])), one['reason']]).sort(), [[0, 'interrupted'], [1, 'request_unreadable'], [2, 'interrupted']]);
  // Its own recording is refused: nobody can say here that it has no outcome yet. That of another is taken.
  const settle = (id: string) => inShop(made, (scope) => made.gateway.unfinished.settle(scope, id, { principal: SARA, carriedOut: true, note: 'Seen in the order system: refund rf-1 of 14:02.' }));
  const refused = await settle(bad).then(() => undefined, (error: { code: string; details?: { reason?: string } }) => [error.code, error.details?.reason]);
  assert.deepEqual(refused, ['integrity_failed', 'request_unreadable']);
  assert.equal((await settle(keys[0] as string)).status, 'executed');
  assert.deepEqual((await unfinished(made)).map(({ id, reason }) => [keys.indexOf(id), reason]).sort(), [[1, 'request_unreadable'], [2, 'interrupted']]);
  // A store that does not answer is another matter: nothing is known then, of any of them, and the list says so by failing.
  made.storage.failing = (call, where) => call === 'kv.get' && where === 'actions.requests';
  assert.equal(await code(unfinished(made)), 'unavailable');
  assert.equal(await code(settle(keys[2] as string)), 'unavailable');
  await assert.rejects(source.collect(tenantScope('demo-shop'), 'cust-7'));
  made.storage.failing = undefined;
  assert.equal((await unfinished(made)).length, 2);
});

const NOTED = { principal: SARA, carriedOut: true, note: 'Seen in the order system: refund rf-1 of 14:02.' };
const refusal = (run: Promise<unknown>): Promise<unknown> => run.then(() => 'done', (error: { code: string; details?: { reason?: string } }) => [error.code, error.details?.reason]);

async function staffed(): Promise<Bench> {
  const made = await connected();
  made.policy.answer = () => 'allow';
  made.packs.actions.set(REFUND.id, { ...REFUND, riskTier: 'medium' });
  made.identity.permissions.set('staff-sara', [SETTLE_PERMISSION]);
  return made;
}

test('a write the system did not answer, whose request record is damaged since: staff are refused before anything is written, and it is shown as one whose outcome cannot be read', async () => {
  const made = await staffed();
  made.system.instead = () => {
    throw new Error('the connection broke');
  };
  await (made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '120.00' }, idempotencyKey: 'key-doubt' }) as Promise<ActionOutcome>);
  made.system.instead = undefined;
  const [found] = await unfinished(made);
  assert.equal(found?.reason, 'unknown');
  const id = found?.id ?? '';
  await inShop(made, (scope) => made.storage.kv.set(scope, 'actions.requests', id, { requestId: 7 }));
  const entries = made.ledger.entries.length;
  const note = await inShop(made, (scope) => made.storage.kv.get(scope, 'actions.unfinished', id));
  assert.deepEqual(await refusal(inShop(made, (scope) => made.gateway.unfinished.settle(scope, id, NOTED))), ['integrity_failed', 'request_unreadable']);
  assert.equal(made.ledger.entries.length, entries, 'nothing went on the ledger');
  assert.deepEqual(await inShop(made, (scope) => made.storage.kv.get(scope, 'actions.unfinished', id)), note, 'and the note is as it was');
  assert.deepEqual((await unfinished(made)).map(({ reason }) => reason), ['request_unreadable']);
});

/** A request record of the right shape whose contents are not what the gateway writes. */
const CONTENTS: Readonly<Record<string, (record: JsonObject) => JsonObject>> = {
  'settled without an outcome': (record) => ({ ...record, state: 'settled' }),
  'a receipt that is a text': (record) => ({ ...record, state: 'settled', outcome: { status: 'executed', receiptId: 'rcp-1', result: {} }, receipt: 'x' }),
  'a receipt that states no outcome': (record) => ({ ...record, state: 'settled', outcome: { status: 'executed', receiptId: 'rcp-1', result: {} }, receipt: { id: 'rcp-1' } }),
  'an outcome that is none': (record) => ({ ...record, state: 'settled', outcome: { status: 'done' } }),
  'an outcome that is a text': (record) => ({ ...record, state: 'settled', outcome: 'executed' }),
  'an outcome without its receipt': (record) => ({ ...record, state: 'settled', outcome: { status: 'executed', result: {} } }),
};

for (const [name, change] of Object.entries(CONTENTS)) {
  test(`a request record with damaged contents (${name}) is damage: its write is shown as one whose outcome cannot be read, with no outcome made up, and its note stays`, async () => {
    const made = await staffed();
    await cutOff(made, 'key-cut');
    made.clock.advance(3 * 60_000);
    const [found] = await unfinished(made);
    assert.equal(found?.reason, 'interrupted');
    const id = found?.id ?? '';
    const stored = await inShop(made, (scope) => made.storage.kv.get<JsonObject>(scope, 'actions.requests', id));
    await inShop(made, (scope) => made.storage.kv.set(scope, 'actions.requests', id, change(stored?.value as JsonObject)));
    for (let look = 0; look < 2; look += 1) assert.deepEqual((await unfinished(made)).map(({ reason, outcome }) => [reason, outcome]), [['request_unreadable', undefined]]);
    assert.deepEqual(await refusal(inShop(made, (scope) => made.gateway.unfinished.settle(scope, id, NOTED))), ['integrity_failed', 'request_unreadable']);
    assert.equal(made.ledger.receipts.some((receipt) => (receipt as unknown as JsonObject)['idempotencyKey'] === 'key-cut' && receipt.stage === 'execution'), false, 'no receipt was written from it');
  });
}
