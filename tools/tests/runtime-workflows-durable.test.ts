/**
 * A workflow on the real packs, gateway, ledger and identity, in which a node dies at any write of
 * any part of it: the customer's words, their yes, the decision of staff, the event they report, and
 * the step that sends. Whatever is left, the jobs in the queue bring the run to its end, the words
 * are sent at most once, and what the run says of itself is what happened.
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { RUN_QUEUE, type AgentRuntime } from '@ameen/agent-runtime';
import type { Principal, StoragePort } from '@ameen/kernel';
import { canonicalJson } from '@ameen/kernel';
import { OVERLAY_KIND, WORKFLOW_CHARS } from '@ameen/packs';
import { dying, tell, worldOf } from './runtime-helpers.js';
import { PRAISE, adding } from './workflow-kit.js';

const PACK = 'generic';
const LEASE_MS = 120_000;
const WORDS = 'You are the best shop in town';
const PARTS = ['words', 'yes', 'decision', 'event', 'sending'] as const;
type Part = (typeof PARTS)[number];

async function place(t: TestContext) {
  const world = await worldOf(t, { packIds: [PACK] });
  const scope = world.scope(PACK);
  const staff = (id: string): Principal => ({ kind: 'staff', id, tenantId: scope.tenantId, authLevel: 'authenticated', roles: id === 'bob' ? ['engineer', 'risk', 'tenant_admin'] : ['engineer', 'risk'], scopes: [], authenticatedAt: new Date(world.clock.now()).toISOString() });
  const nodeOn = (storage: StoragePort, nodeId: string): AgentRuntime => world.node({ storage, nodeId, identity: world.identity });
  const runtime = nodeOn(world.storage, 'alive');
  await world.as(PACK, async () => {
    const change = await world.policy.approvals.submit(scope, { kind: OVERLAY_KIND, payload: (await world.overlays.propose(scope, adding(PRAISE)['overlay'], staff('alice'))).payload, reason: 'words for the shop', maker: staff('alice') });
    await world.policy.approvals.decide(scope, change.id, { checker: staff('bob'), approve: true });
    await world.policy.approvals.apply(scope, change.id, { by: staff('alice') });
  });
  const say = (text: string, by: AgentRuntime): Promise<unknown> => tell(world, text, { idempotencyKey: text }, by, PACK);
  const run = async () => (await world.as(PACK, () => runtime.runs.list(scope))).items[0];
  /** Every job of runs that is due, by one node. Nobody but the queue says which run there is. */
  const jobs = async (by: AgentRuntime): Promise<void> => world.as(PACK, async () => {
    for (const job of await world.store.storage.jobs.lease(scope, RUN_QUEUE, { workerId: 'worker', leaseMs: 1000, limit: 100 })) {
      await by.runs.look(scope, { runId: String(job.payload['runId']), at: Number(job.payload['at']) });
      await world.store.storage.jobs.complete(scope, job);
    }
  });
  const part: Record<Part, (by: AgentRuntime) => Promise<unknown>> = {
    words: async (by) => {
      await say('praise for the shop', by);
      await say(WORDS, by);
    },
    yes: (by) => say('yes', by),
    decision: async (by) => {
      const shown = await run();
      if (shown?.approval) await world.as(PACK, () => by.runs.decide(scope, shown.id, { principal: staff('alice'), digest: shown.approval?.digest ?? '', accepted: true }));
    },
    event: async (by) => {
      const shown = await run();
      if (shown?.events.includes('looked-into')) await world.as(PACK, () => by.runs.report(scope, shown.id, { principal: staff('bob'), event: 'looked-into' }));
    },
    sending: jobs,
  };
  const records = async () => (await world.trust.ledger.read(scope, { limit: 1000 })).records;
  return { world, scope, staff, nodeOn, runtime, run, jobs, part, started: async () => (await records()).filter(({ body }) => body['type'] === 'action.execution.started').length };
}

for (const dies of PARTS) {
  test(`a node that dies at any write of this part: ${dies}. The run ends, and the words are sent at most once`, { timeout: 10 * 60_000 }, async (t) => {
    const ends = new Set<string>();
    let tried = 0;
    for (let at = 1; ; at += 1) {
      const { world, scope, staff, nodeOn, runtime, run, jobs, part, started } = await place(t);
      for (const before of PARTS.slice(0, PARTS.indexOf(dies))) await part[before](runtime);
      const node = dying(world.storage, at);
      await part[dies](nodeOn(node.storage, 'dying')).catch(() => undefined);
      if (!node.dead()) break;
      tried += 1;
      const where = `${dies}, write ${at}`;
      world.clock.advance(LEASE_MS + 1);
      // Whoever was cut off does it once more, as people do; a message is delivered again.
      for (const again of PARTS.slice(PARTS.indexOf(dies), 4)) await part[again](runtime);
      for (let round = 0; (await run())?.waitsFor !== 'ended'; round += 1) {
        assert.ok(round < 60, `${where}: the run does not end: ${JSON.stringify(await run())}`);
        const state = (await run())?.waitsFor;
        if (state === undefined) break;
        await jobs(runtime);
        if (state === 'approval') await part.decision(runtime);
        await part.event(runtime);
        if (state === 'outcome') await world.as(PACK, async () => {
          // Staff look into the system itself, and record what they found.
          for (const { id, outcome } of (await world.gateway.unfinished.list(scope, {})).items) if (outcome === undefined) await world.gateway.unfinished.settle(scope, id, { principal: staff('bob'), carriedOut: true, note: 'It is in the system of the shop.' });
        });
        world.clock.advance(5 * 60_000);
      }
      const [end, sent] = [(await run())?.outcome?.end ?? 'none', await started()];
      assert.ok(sent <= 1, `${where}: sent ${sent} times`);
      if (end === 'completed') assert.equal(sent, 1, where);
      ends.add(`${end}:${sent}`);
      if (dies !== 'words' && dies !== 'yes') assert.equal(end, 'completed', where);
      assert.equal((await world.trust.ledger.verify(scope)).ok, true, where);
      await world.close();
    }
    t.diagnostic(`${tried} writes; ${[...ends].sort().join(', ')}`);
    assert.ok(tried >= 3, String(tried));
    assert.ok(ends.has('completed:1'));
  });
}

test('the pack that ships: an order on its way is cancelled only when staff agree, and then only with the yes of the customer who comes back', async (t) => {
  for (const accepted of [true, false]) {
    const { world, scope, staff, runtime, run, jobs } = await place(t);
    const say = async (text: string) => (await tell(world, text, {}, runtime, PACK)).response;
    const cancelled = async (): Promise<number> => (await world.trust.ledger.read(scope, { limit: 1000 })).records.filter(({ body }) => body['requestedActionId'] === 'orders.cancel_order' && body['outcome'] === 'executed').length;
    await say('stop my delivery');
    assert.equal((await say('DS-20417')).status, 'needs_confirmation');
    assert.match((await say('yes')).text, /A colleague decides/);
    const waits = await run();
    assert.deepEqual([waits?.waitsFor, waits?.approval?.action.id, waits?.approval?.args], ['approval', 'orders.cancel_order', { order: 'DS-20417' }]);
    await world.as(PACK, () => runtime.runs.decide(scope, waits?.id ?? '', { principal: staff('alice'), digest: waits?.approval?.digest ?? '', accepted }));
    await jobs(runtime);
    assert.equal(await cancelled(), 0, 'staff do not stand in for the customer');
    const back = await say('hello');
    if (!accepted) {
      assert.match(back.text, /could not be called back/);
      assert.equal((await run())?.outcome?.end, 'completed');
      continue;
    }
    assert.match(back.text, /Still waiting for your answer/);
    const asked = await say('yes');
    const done = asked.status === 'needs_confirmation' ? await say('yes') : asked;
    assert.equal(done.status, 'answered', done.text);
    assert.deepEqual([await cancelled(), (await run())?.outcome?.end], [1, 'completed']);
  }
});

test('the pack that ships: whoever leaves before the question of the gateway, and comes back after its time, hears that it is over and not that nobody knows', async (t) => {
  const { world, scope, staff, runtime, run, jobs } = await place(t);
  const say = async (text: string) => (await tell(world, text, {}, runtime, PACK)).response;
  for (const text of ['stop my delivery', 'DS-20417', 'yes']) await say(text);
  const waits = await run();
  await world.as(PACK, () => runtime.runs.decide(scope, waits?.id ?? '', { principal: staff('alice'), digest: waits?.approval?.digest ?? '', accepted: true }));
  await jobs(runtime);
  const asked = await say('hello');
  assert.ok(asked.confirmation, asked.text);
  world.clock.advance(7 * 86_400_000 + 60_000);
  await jobs(runtime);
  assert.deepEqual((await run())?.outcome, { end: 'expired' });
  const back = await say('hello');
  assert.match(back.text, /The time to answer is over/);
  assert.doesNotMatch(back.text, /not known/);
});

test('the largest workflow the loader takes begins and comes to its end; one with a character more is refused', async (t) => {
  const { world, scope, staff, runtime, run, jobs } = await place(t);
  const says = Array.from({ length: 16 }, (_, n) => ({ id: `s${n}`, kind: 'say', text: { en: '', ar: 'ب' }, next: n === 15 ? 'send' : `s${n + 1}` }));
  const flow = { id: 'x-long', title: { en: 'Long', ar: 'طويل' }, description: 'Says much.', start: 's0', patterns: ['the long way'], steps: [...says, { id: 'send', kind: 'action', action: 'orders.track_order', arguments: {}, next: 'done', onFailure: 'done' }, { id: 'done', kind: 'end' }] };
  const { description: _text, patterns: _patterns, ...held } = flow;
  let rest = WORKFLOW_CHARS - canonicalJson(held as never).length;
  for (const one of says) {
    const chars = Math.min(rest, 2000);
    one.text.en = 'w'.repeat(chars);
    rest -= chars;
  }
  assert.equal(rest === 0 && says.every(({ text }) => text.en !== ''), true, `${rest}`);
  assert.equal(canonicalJson(held as never).length, WORKFLOW_CHARS);
  const propose = (one: object) => world.as(PACK, () => world.overlays.propose(scope, adding(PRAISE, one)['overlay'], staff('alice')));
  await assert.rejects(propose({ ...flow, title: { ...flow.title, en: 'Longe' } }), /x-long: has 32769 characters/);
  const { payload } = await propose(flow);
  await world.as(PACK, async () => {
    const change = await world.policy.approvals.submit(scope, { kind: OVERLAY_KIND, payload, reason: 'a long workflow', maker: staff('alice') });
    await world.policy.approvals.decide(scope, change.id, { checker: staff('bob'), approve: true });
    await world.policy.approvals.apply(scope, change.id, { by: staff('alice') });
  });
  const said = (await tell(world, 'the long way', {}, runtime, PACK)).response;
  assert.equal((await run())?.workflow.id, 'x-long', said.text.slice(0, 200));
  await jobs(runtime);
  assert.deepEqual((await run())?.outcome, { end: 'completed' });
});
