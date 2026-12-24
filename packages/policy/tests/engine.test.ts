/** The engine behind `PolicyPort`: versions, activation, and refusal whenever it cannot be sure. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformError, withTenant, type JsonObject, type PolicyDecision, type Tenant, type TenantId } from '@ameen/kernel';
import { ACTIVE_KEY, ACTIVE_NAMESPACE, RULE_SETS, type RuleSet } from '../src/index.js';
import { ALICE, BOB, HOTEL, MINUTE, SHOP, START, action, activateByApproval, activateFirst, fixture, principal, rejectsWith, request } from './fakes.js';

const ALWAYS = { field: 'action.id', op: 'exists', value: true } as const;
const allowAll = (version: string): RuleSet => ({ schema: 1, version, rules: [{ id: 'all', when: ALWAYS, effect: 'allow' }] });
const denyAll = (version: string): RuleSet => ({ schema: 1, version, rules: [{ id: 'none', when: ALWAYS, effect: 'deny', reason: { code: 'frozen' } }] });

test('a decision carries the version and digest of the rule set that produced it', async () => {
  const f = fixture();
  const version = await activateFirst(f, allowAll('2026.12-a'));
  const decision = await f.engine.decide(f.shop, request());
  assert.match(version, /^2026\.12-a@sha-256:[A-Za-z0-9_-]{43}$/);
  assert.equal(decision.policyVersion, version);
  assert.equal(decision.effect, 'allow');
  assert.deepEqual(decision.reasons, [{ code: 'rule_matched', ruleId: 'all' }]);
  assert.equal(decision.decidedAt, new Date(START).toISOString());
  assert.ok(Object.isFrozen(decision));
});

test('after an approved activation, decisions report the new version, and the old one before it', async () => {
  const f = fixture();
  const first = await activateFirst(f, allowAll('v1'));
  assert.equal((await f.engine.decide(f.shop, request())).policyVersion, first);
  const second = await activateByApproval(f, denyAll('v2'));
  const decision = await f.engine.decide(f.shop, request());
  assert.notEqual(second, first);
  assert.equal(decision.policyVersion, second);
  assert.equal(decision.effect, 'deny');
  const active = await f.ruleSets.active(f.shop);
  assert.deepEqual(active?.previous, { version: 'v1', digest: first.slice('v1@'.length) });
  assert.equal(active?.authority.kind, 'approval');
  assert.deepEqual(f.ledger.types().filter((type) => type.startsWith('policy.')), ['policy.rule_set.stored', 'policy.rule_set.bootstrapped', 'policy.rule_set.stored', 'policy.rule_set.activated']);
});

test('two rule sets with one version label but other content have different versions in decisions', async () => {
  const [a, b] = [fixture(), fixture()];
  const one = await activateFirst(a, allowAll('v1'));
  const other = await activateFirst(b, denyAll('v1'));
  assert.notEqual(one, other);
});

test('with no active rule set there is no decision: unavailable, never an allow', async () => {
  const f = fixture();
  await rejectsWith(f.engine.decide(f.shop, request()), 'unavailable');
  await f.ruleSets.store(f.shop, allowAll('v1'), ALICE);
  await rejectsWith(f.engine.decide(f.shop, request()), 'unavailable', 'stored is not active');
});

test('a tenant decides by its own rule set only', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  await rejectsWith(f.engine.decide(f.hotel, request()), 'unavailable', 'the other tenant has no rules');
  await f.ruleSets.store(f.hotel, denyAll('v1'), principal('staff-h', 'staff', HOTEL));
  await f.ruleSets.bootstrap(f.hotel, 'v1', principal('staff-h', 'staff', HOTEL));
  assert.equal((await f.engine.decide(f.hotel, request())).effect, 'deny');
  assert.equal((await f.engine.decide(f.shop, request())).effect, 'allow');
});

test('inside one tenant flow the engine refuses the scope of another tenant', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  const tenant = { id: HOTEL as TenantId } as Tenant;
  await rejectsWith(() => withTenant(tenant, () => f.engine.decide(f.shop, request())), 'tenant_scope_violation');
  await rejectsWith(() => f.engine.decide({ tenantId: SHOP } as never, request()), 'tenant_scope_violation', 'something that only looks like a scope');
});

test('when storage fails the engine rejects with unavailable', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  f.storage.failing = (call) => call === 'kv.get';
  await rejectsWith(f.engine.decide(f.shop, request()), 'unavailable');
  f.storage.failing = undefined;
  // A version that was never loaded on this node needs the document, and that read fails too.
  const fresh = fixture({ storage: f.storage, clock: f.clock, ledger: f.ledger });
  f.storage.failing = (call) => call === 'documents.get';
  await rejectsWith(fresh.engine.decide(f.shop, request()), 'unavailable');
});

test('a stored rule set changed behind the platform is not used', async () => {
  const f = fixture();
  await activateFirst(f, denyAll('v1'));
  const stored = f.storage.document(SHOP, RULE_SETS, 'v1');
  assert.ok(stored);
  // Someone with the database turns the deny into an allow. A node that has not loaded it yet reads it now.
  ((stored.value['content'] as { rules: { effect: string }[] }).rules[0] as { effect: string }).effect = 'allow';
  const fresh = fixture({ storage: f.storage, clock: f.clock, ledger: f.ledger });
  const error = await rejectsWith(fresh.engine.decide(f.shop, request()), 'unavailable');
  assert.equal((error.cause as PlatformError).code, 'integrity_failed');
});

test('a stored rule set that no longer validates is not used', async () => {
  const f = fixture();
  await activateFirst(f, denyAll('v1'));
  const stored = f.storage.document(SHOP, RULE_SETS, 'v1');
  ((stored?.value['content'] as { rules: { effect: string }[] }).rules[0] as { effect: string }).effect = 'permit';
  const fresh = fixture({ storage: f.storage, clock: f.clock, ledger: f.ledger });
  await rejectsWith(fresh.engine.decide(f.shop, request()), 'unavailable');
});

test('a pointer to a version that is not stored gives no decision', async () => {
  const f = fixture();
  await f.storage.kv.set(f.shop, ACTIVE_NAMESPACE, ACTIVE_KEY, { version: 'ghost', digest: 'sha-256:x' });
  await rejectsWith(f.engine.decide(f.shop, request()), 'unavailable');
});

test('a request that is not shaped as the contract says is refused', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  const bad: Record<string, unknown>[] = [
    { args: undefined },
    { args: [] },
    { at: 'yesterday' },
    { at: '2026-12-24T08:00:00' },
    { customer: { authLevel: 'root' } },
    { action: { id: 7 } },
    { requestId: '' },
    { requestId: 'x'.repeat(257) },
  ];
  for (const over of bad) await rejectsWith(f.engine.decide(f.shop, request(over as never)), 'validation_failed', JSON.stringify(over));
});

test('the time a request states must be near the clock', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  assert.equal((await f.engine.decide(f.shop, request({}, START - 4 * MINUTE))).effect, 'allow');
  await rejectsWith(f.engine.decide(f.shop, request({}, START - 6 * MINUTE)), 'validation_failed');
  await rejectsWith(f.engine.decide(f.shop, request({}, START + 6 * MINUTE)), 'validation_failed');
});

test('each effect comes with what the contract requires of it', async () => {
  const f = fixture();
  const when = (effect: string): JsonObject => ({ field: 'args.want', op: 'eq', value: effect });
  await activateFirst(f, {
    schema: 1,
    version: 'v1',
    rules: [
      { id: 'c1', when: when('confirm'), effect: 'confirm', confirmation: { expiresInMs: 120_000, prompt: { en: 'Refund?' } } },
      { id: 'c2', when: when('confirm'), effect: 'confirm', confirmation: { expiresInMs: 60_000, dualControl: true } },
      { id: 's1', when: when('step_up'), effect: 'step_up', requiredAuthLevel: 'authenticated' },
      { id: 's2', when: when('step_up'), effect: 'step_up' },
      { id: 'e1', when: when('escalate'), effect: 'escalate', queue: 'supervisors' },
      { id: 'a1', when: when('allow'), effect: 'allow' },
    ],
  } as unknown as RuleSet);
  const decide = (want: string): Promise<PolicyDecision> => f.engine.decide(f.shop, request({ args: { want, total: '1' }, customer: { id: 'cust-7', authLevel: 'identified' } }));
  const confirm = await decide('confirm');
  assert.deepEqual(confirm.effect === 'confirm' && confirm.confirmation, { expiresInMs: 60_000, dualControl: true, prompt: { en: 'Refund?' } }, 'the strictest of the matching terms');
  const stepUp = await decide('step_up');
  assert.equal(stepUp.effect === 'step_up' && stepUp.requiredAuthLevel, 'step_up', 'the highest level asked');
  const escalate = await decide('escalate');
  assert.equal(escalate.effect === 'escalate' && escalate.queue, 'supervisors');
  assert.equal((await decide('allow')).effect, 'allow');
  const none = await decide('nothing');
  assert.deepEqual([none.effect, none.reasons], ['deny', [{ code: 'no_rule_matched' }]]);
});

test('a rule set is validated when stored; a stored version never changes', async () => {
  const f = fixture();
  const error = await rejectsWith(f.ruleSets.store(f.shop, { schema: 1, version: 'v1', rules: [{ id: 'a', when: { field: 'args.a', op: 'like', value: 1 }, effect: 'allow' }] }, ALICE), 'validation_failed');
  assert.deepEqual((error.details?.['issues'] as { path: string }[]).map((issue) => issue.path), ['$.rules[0].when.op']);
  assert.equal(await f.ruleSets.get(f.shop, 'v1'), undefined);
  assert.deepEqual(f.ledger.types(), []);
  const stored = await f.ruleSets.store(f.shop, allowAll('v1'), ALICE);
  assert.deepEqual(await f.ruleSets.store(f.shop, allowAll('v1'), BOB), stored, 'the same content again is the same version');
  await rejectsWith(f.ruleSets.store(f.shop, denyAll('v1'), ALICE), 'conflict');
  assert.equal((await f.ruleSets.get(f.shop, 'v1'))?.digest, stored.digest);
  assert.deepEqual((await f.ruleSets.list(f.shop)).items, [{ version: 'v1', digest: stored.digest, storedAt: stored.storedAt, storedBy: { kind: 'staff', id: 'staff-alice' } }]);
});

test('the first rule set may be activated by one person; after that, never again', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  await f.ruleSets.store(f.shop, denyAll('v2'), ALICE);
  await rejectsWith(f.ruleSets.bootstrap(f.shop, 'v2', ALICE), 'conflict');
  assert.equal((await f.ruleSets.active(f.shop))?.version, 'v1');
  assert.ok(!f.ledger.types().includes('policy.rule_set.activated'));
});

test('storing, asking for activation and the first activation each need their permission', async () => {
  const f = fixture();
  f.grants.set('staff-carol', ['policy.read']);
  const carol = principal('staff-carol');
  await rejectsWith(f.ruleSets.store(f.shop, allowAll('v1'), carol), 'forbidden');
  await f.ruleSets.store(f.shop, allowAll('v1'), ALICE);
  await rejectsWith(f.ruleSets.requestActivation(f.shop, { version: 'v1', reason: 'go', maker: carol }), 'forbidden');
  await rejectsWith(f.ruleSets.bootstrap(f.shop, 'v1', carol), 'forbidden');
  assert.deepEqual(f.asked.filter((line) => line.startsWith('staff-carol')), ['staff-carol:policy.propose', 'staff-carol:policy.propose', 'staff-carol:policy.approve']);
  assert.equal(await f.ruleSets.active(f.shop), undefined);
});

test('nothing is stored or activated when the ledger cannot record it', async () => {
  const f = fixture();
  f.ledger.failing = (type) => type === 'policy.rule_set.stored';
  await rejectsWith(f.ruleSets.store(f.shop, allowAll('v1'), ALICE), 'unavailable');
  assert.equal(await f.ruleSets.get(f.shop, 'v1'), undefined);
  f.ledger.failing = (type) => type === 'policy.rule_set.bootstrapped';
  await f.ruleSets.store(f.shop, allowAll('v1'), ALICE);
  await rejectsWith(f.ruleSets.bootstrap(f.shop, 'v1', ALICE), 'unavailable');
  assert.equal(await f.ruleSets.active(f.shop), undefined);
  await rejectsWith(f.engine.decide(f.shop, request()), 'unavailable');
});

test('activation applies exactly the content that was approved', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  await f.ruleSets.store(f.shop, denyAll('v2'), ALICE);
  const change = await f.ruleSets.requestActivation(f.shop, { version: 'v2', reason: 'freeze', maker: ALICE });
  await f.approvals.decide(f.shop, change.id, { checker: BOB, approve: true });
  // Between approval and application the stored rule set is swapped for one that allows everything.
  const stored = f.storage.document(SHOP, RULE_SETS, 'v2');
  ((stored?.value['content'] as { rules: { effect: string }[] }).rules[0] as { effect: string }).effect = 'allow';
  await rejectsWith(f.approvals.apply(f.shop, change.id, { by: ALICE }), 'integrity_failed');
  assert.equal((await f.ruleSets.active(f.shop))?.version, 'v1');
  assert.equal((await f.approvals.get(f.shop, change.id))?.status, 'failed');
  assert.equal(f.ledger.last('approval.apply_failed').data['failure'], 'integrity_failed');
});

test('an action without limits is not counted and its arguments are not read for an amount', async () => {
  const f = fixture();
  await activateFirst(f, allowAll('v1'));
  await f.engine.decide(f.shop, request());
  const before = f.storage.calls.length;
  await f.engine.decide(f.shop, request({ action: action({ slots: [] }), args: {} }));
  assert.deepEqual(f.storage.calls.slice(before), ['kv.get'], 'one read of the pointer; the rule set is cached');
});
