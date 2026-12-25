/**
 * The turn engine on the real packs, the real action gateway, policy, ledger and model gateway:
 * what crosses those borders. The engine's own behaviour is tested beside it, with stand-ins.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionRequest, ConfirmationSubmission, ModelRequest } from '@ameen/kernel';
import { PATTERN_TEXT_CHARS as RUNTIME_CHARS } from '@ameen/agent-runtime';
import type { MockScript } from '@ameen/model-gateway';
import { PATTERN_TEXT_CHARS as PACK_CHARS } from '@ameen/packs';
import { CUSTOMER, listening, tell, watched, worldOf } from './runtime-helpers.js';

/** The entries the engine wrote to the tenant's ledger, oldest first. */
async function records(world: Awaited<ReturnType<typeof worldOf>>, prefix = 'runtime.'): Promise<{ type: string; body: unknown }[]> {
  const page = await world.as('bank', () => world.trust.ledger.read(world.scope('bank'), { limit: 1000 }));
  return page.records.map(({ body }) => ({ type: String(body['type'] ?? ''), body })).filter(({ type }) => type.startsWith(prefix));
}

test('the engine matches the same length of text the packs counted their patterns for', () => {
  assert.equal(RUNTIME_CHARS, PACK_CHARS);
});

test('a turn outside any tenant flow reaches the gateway inside the tenant\'s flow, and the turn is on the ledger', async (t) => {
  const log = { requests: [] as ActionRequest[], confirmations: [] as ConfirmationSubmission[] };
  const world = await worldOf(t, { wrapActions: watched(log) });
  const told = await tell(world, 'show all my account balances');
  // Outside the tenant's flow the gateway refuses everything with `tenant_missing`; here it answered.
  assert.equal(told.response.status, 'answered', told.response.text);
  assert.match(told.response.text, /\*\*\*\*1234/);
  assert.doesNotMatch(told.response.text, /000000001234/);
  assert.deepEqual(log.requests.map(({ actionId, args, strategyLevel, actor }) => [actionId, args, strategyLevel, actor]), [['accounts.get_balance', { account: 'all' }, 'L1', { kind: 'agent', id: 'accounts', onBehalfOf: { kind: 'customer', id: CUSTOMER.id } }]]);
  const written = await records(world);
  assert.deepEqual(written.map(({ type }) => type), ['runtime.disclosure.shown', 'runtime.turn.completed']);
  assert.equal((await world.as('bank', () => world.trust.ledger.verify(world.scope('bank')))).ok, true);
  // The receipt of the action is the gateway's, and the turn names it.
  assert.equal(told.response.receiptIds.length, 1);
  assert.equal(JSON.stringify(written).includes(told.response.receiptIds[0] as string), true);
});

test('a transfer: asked at L3, confirmed with a yes in the same session, and the receipts are named', async (t) => {
  const log = { requests: [] as ActionRequest[], confirmations: [] as ConfirmationSubmission[] };
  const world = await worldOf(t, { wrapActions: watched(log) });
  const asked = await tell(world, 'transfer 500 from my current account to Omar Sample');
  assert.deepEqual([asked.response.status, asked.response.strategyLevel, log.requests.at(-1)?.strategyLevel], ['needs_confirmation', 'L3', 'L3']);
  assert.deepEqual(log.requests.at(-1)?.args, { beneficiary: 'Omar Sample', amount: '500', sourceAccount: 'Everyday Current' });
  assert.equal(asked.response.ui[0]?.component, 'transfer_confirmation');
  // Another session of the same customer cannot say yes to it.
  const elsewhere = await tell(world, 'yes', { sessionId: 's-other' });
  assert.equal(log.confirmations.length, 0, elsewhere.response.text);
  const done = await tell(world, 'yes');
  assert.equal(done.response.status, 'answered', done.response.text);
  assert.deepEqual(log.confirmations.map(({ actor, accepted }) => [actor, accepted]), [[{ kind: 'customer', id: CUSTOMER.id }, true]]);
  // A customer who is not identified gets no data of anybody.
  const anonymous = await tell(world, 'show all my account balances', { sessionId: 's-anon', customer: { authLevel: 'anonymous' } });
  assert.notEqual(anonymous.response.status, 'answered');
  assert.doesNotMatch(anonymous.response.text, /18250/);
});

test('through the real model gateway: honest wording comes back whole, an invented figure is caught, and the name goes as a personal value', async (t) => {
  let wording = 'Your Everyday Current account has 18,250.40 AED available and Goal Savings has 64,000 AED.';
  const seen: string[] = [];
  const mock: MockScript = (call) => {
    seen.push(JSON.stringify([call.system, call.messages]));
    return call.output ? undefined : { text: wording, toolCalls: [], finish: 'stop' };
  };
  const calls: ModelRequest[] = [];
  const world = await worldOf(t, { mock });
  const runtime = world.node({ wording: 'model', customerName: async () => 'Layla Demo Hassan', model: listening(calls, world.models.model) });
  const honest = await tell(world, 'show all my account balances', {}, runtime);
  assert.equal(honest.response.text, wording);
  assert.equal(honest.trace?.grounding, 'verified');
  assert.deepEqual(calls[0]?.personalValues, ['Layla Demo Hassan']);
  // The tenant asks for anonymisation: the name that was written into the instructions did not leave as it is.
  assert.match(calls[0]?.system ?? '', /Layla Demo Hassan/);
  assert.equal(seen.some((sent) => sent.includes('Layla')), false);
  wording = 'Your Everyday Current account has 19,250.40 AED available.';
  const invented = await tell(world, 'show all my account balances', { sessionId: 's-2' }, runtime);
  assert.equal(invented.trace?.grounding, 'fallback');
  assert.match(invented.response.text, /available 18250.4/);
  assert.doesNotMatch(invented.response.text, /19,250/);
  assert.ok((await records(world, 'runtime.answer.rejected')).length >= 2);
});

test('safe mode and the kill switch on the real ledger: a stopped tenant is refused with a record, and another tenant is not touched', async (t) => {
  const world = await worldOf(t, { packIds: ['bank', 'generic'] });
  await world.as('bank', () => world.runtime.switches.set(world.scope('bank'), { mode: 'stopped', by: { kind: 'staff', id: 'bob' }, reason: 'drill' }));
  assert.equal((await tell(world, 'show all my account balances')).response.status, 'refused');
  assert.deepEqual((await records(world)).map(({ type }) => type), ['runtime.mode.changed', 'runtime.turn.refused']);
  const shop = await tell(world, 'hello', {}, world.runtime, 'generic');
  assert.equal(shop.response.status, 'answered');
});
