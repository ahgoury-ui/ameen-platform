/**
 * Maker–checker and break-glass, after review round 1: people are compared through their
 * credentials, a request is about what its content says, an approval holds only for the state it
 * was given for, and a break-glass approval lasts as long as its grant.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Principal } from '@ameen/kernel';
import { ACTIVATE_KIND, CHANGES, type AppliedChange, type RuleSet } from '../src/index.js';
import { ALICE, BOB, CAROL, DAY, MINUTE, activateByApproval, activateFirst, fixture, principal, reasonOf, rejectsWith, type Fixture } from './fakes.js';

const KIND = 'settings.change';
const REASON = 'Outage INC-42: the greeting blocks every chat and no checker is on shift.';
const rules = (version: string, effect: 'allow' | 'deny' = 'deny'): RuleSet => ({ schema: 1, version, rules: [{ id: 'all', when: { field: 'action.id', op: 'exists', value: true }, effect }] });
/** A key, or an agent, that a member of staff answers for: what the identity module puts on the principal. */
const behind = (id: string, person: Principal, kind: Principal['kind'] = 'service'): Principal => ({ ...principal(id, kind), responsible: { kind: 'staff', id: person.id } });

function world(): Fixture & { applied: AppliedChange[] } {
  const f = fixture();
  const applied: AppliedChange[] = [];
  f.approvals.register({ kind: KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true, subjectOf: (payload) => `settings:${Object.keys(payload).join(',')}`, apply: async (_scope, change) => void applied.push(change) });
  return { ...f, applied };
}

const submit = (w: Fixture, maker: Principal, payload: JsonObject = { greeting: 'hello' }) => w.approvals.submit(w.shop, { kind: KIND, payload, reason: 'new wording', maker });

test('a change made with an API key cannot be approved by the person who issued the key', async () => {
  const w = world();
  for (const key of [behind('api-key:K1', ALICE), behind('api-key:K2-issued-with-K1', ALICE), behind('api-key:K1-rotated', ALICE), behind('config-agent', ALICE, 'agent')]) {
    const change = await submit(w, key);
    assert.deepEqual(change.maker, { kind: key.kind, id: key.id, onBehalfOf: { kind: 'staff', id: 'staff-alice' } });
    assert.deepEqual(change.persons, [key.id, 'staff-alice']);
    assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: ALICE, approve: true }), 'forbidden', key.id)), 'self_approval', key.id);
    assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: { ...ALICE, roles: ['risk'] }, approve: false }), 'forbidden')), 'self_approval');
    assert.equal((await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true })).status, 'approved', 'another person can');
  }
  assert.deepEqual(w.ledger.last('approval.submitted').data['persons'], ['config-agent', 'staff-alice']);
});

test('the person behind a credential is who the platform says, whatever the submitter says', async () => {
  const w = world();
  const change = await w.approvals.submit(w.shop, { kind: KIND, payload: { greeting: 'x' }, reason: 'r', maker: behind('api-key:K1', ALICE), onBehalfOf: { kind: 'staff', id: 'staff-carol' } } as never);
  assert.deepEqual([change.maker.onBehalfOf?.id, change.persons], ['staff-alice', ['api-key:K1', 'staff-alice']], 'the record names the person the platform knows, and nobody else');
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: ALICE, approve: true }), 'forbidden')), 'self_approval');
  // Naming someone is not a way to shut them out as checker either.
  assert.equal((await w.approvals.decide(w.shop, change.id, { checker: CAROL, approve: true })).status, 'approved');
  // A member of staff asks in their own name: what they add about acting for someone reaches neither the request nor the ledger.
  const own = await w.approvals.submit(w.shop, { kind: KIND, payload: { greeting: 'y' }, reason: 'r', maker: ALICE, onBehalfOf: { kind: 'staff', id: 'staff-bob' } } as never);
  assert.deepEqual([own.maker, w.ledger.last('approval.submitted').actor], [{ kind: 'staff', id: 'staff-alice' }, { kind: 'staff', id: 'staff-alice' }]);
  assert.equal((await w.approvals.decide(w.shop, own.id, { checker: BOB, approve: true })).status, 'approved');
});

test('the comparison goes both ways: a checker who stands behind the maker, or behind whom the maker stands', async () => {
  const w = world();
  const byAlice = await submit(w, ALICE);
  const bobForAlice: Principal = { ...BOB, responsible: { kind: 'staff', id: 'staff-alice' } };
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, byAlice.id, { checker: bobForAlice, approve: true }), 'forbidden')), 'self_approval');
  const byKeyOfBob = await submit(w, behind('api-key:K9', BOB));
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, byKeyOfBob.id, { checker: BOB, approve: true }), 'forbidden')), 'self_approval');
  assert.equal((await w.approvals.decide(w.shop, byKeyOfBob.id, { checker: ALICE, approve: true })).status, 'approved');
});

test('a credential nobody answers for cannot ask for a change that needs a second person', async () => {
  const w = world();
  const makers: [string, Principal, object][] = [
    ['a service', principal('api-key:orphan', 'service'), {}],
    ['a service that names a person itself', principal('api-key:orphan', 'service'), { onBehalfOf: { kind: 'staff', id: 'staff-carol' } }],
    ['an agent', principal('config-agent', 'agent'), {}],
    ['a key a customer answers for', { ...principal('api-key:c', 'service'), responsible: { kind: 'customer', id: 'cust-7' } }, {}],
    ['the system', principal('scheduler', 'system'), {}],
  ];
  for (const [name, maker, more] of makers) {
    const error = await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, payload: { greeting: 'x' }, reason: 'r', maker, ...more }), 'forbidden', name);
    assert.equal(reasonOf(error), 'maker_without_person', name);
  }
  assert.equal(w.ledger.types().filter((type) => type === 'approval.refused').length, makers.length);
  assert.deepEqual((await w.approvals.list(w.shop)).items, []);
  await rejectsWith(w.ruleSets.store(w.shop, rules('v1'), ALICE).then(() => w.ruleSets.requestActivation(w.shop, { version: 'v1', reason: 'r', maker: principal('api-key:orphan', 'service') })), 'forbidden');
});

test('a request is about what its content says: the subject is derived, and a different one is refused', async () => {
  const w = world();
  await activateFirst(w, rules('v1'));
  await w.ruleSets.store(w.shop, rules('harmless'), ALICE);
  const evil = await w.ruleSets.store(w.shop, rules('evil', 'allow'), ALICE);
  const payload = { version: 'evil', digest: evil.digest, replaces: { version: 'v1', digest: (await w.ruleSets.active(w.shop))?.digest ?? '' } };
  await rejectsWith(w.approvals.submit(w.shop, { kind: ACTIVATE_KIND, subject: 'rule-set:harmless', payload, reason: 'activate harmless', maker: ALICE }), 'validation_failed');
  const change = await w.approvals.submit(w.shop, { kind: ACTIVATE_KIND, payload, reason: 'activate', maker: ALICE });
  assert.equal(change.subject, 'rule-set:evil');
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  assert.equal(w.ledger.last('approval.submitted').data['subject'], 'rule-set:evil');
  assert.equal(w.ledger.last('approval.approved').data['subject'], 'rule-set:evil', 'the checker\'s entry names the version that was approved');
  for (const bad of [{ version: 'evil', digest: evil.digest }, { ...payload, also: 'this' }, { ...payload, version: 7 }, { ...payload, replaces: 'v1' }, {}]) {
    await rejectsWith(w.approvals.submit(w.shop, { kind: ACTIVATE_KIND, payload: bad as JsonObject, reason: 'r', maker: ALICE }), 'validation_failed', JSON.stringify(bad));
  }
  const settings = await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, subject: 'settings:footer', payload: { greeting: 'x' }, reason: 'r', maker: ALICE }), 'validation_failed');
  assert.match(settings.message, /derived from its content/);
});

test('a break-glass grant for one subject does not cover a request that is really about another', async () => {
  const w = world();
  await activateFirst(w, rules('v1'));
  await w.ruleSets.store(w.shop, rules('evil', 'allow'), ALICE);
  const change = await w.ruleSets.requestActivation(w.shop, { version: 'evil', reason: 'r', maker: ALICE });
  const grant = await w.breakGlass.open(w.shop, { principal: ALICE, kind: ACTIVATE_KIND, subject: 'rule-set:harmless', reason: REASON });
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'forbidden')), 'grant_does_not_cover');
});

test('an approval holds for the rule set it was given to replace: when another is active by then, it is void', async () => {
  const w = world();
  await activateFirst(w, rules('v1'));
  await w.ruleSets.store(w.shop, rules('v2', 'allow'), ALICE);
  const stale = await w.ruleSets.requestActivation(w.shop, { version: 'v2', reason: 'open up', maker: ALICE });
  assert.deepEqual((stale.payload['replaces'] as JsonObject)['version'], 'v1');
  await w.approvals.decide(w.shop, stale.id, { checker: BOB, approve: true });
  await activateByApproval(w, rules('v3-strict'));
  w.clock.advance(6 * DAY);
  await rejectsWith(w.approvals.apply(w.shop, stale.id, { by: ALICE }), 'conflict');
  assert.equal((await w.ruleSets.active(w.shop))?.version, 'v3-strict', 'the newer rule set stays');
  assert.deepEqual([(await w.approvals.get(w.shop, stale.id))?.status, (await w.approvals.get(w.shop, stale.id))?.failure], ['failed', 'conflict']);
  const entry = w.ledger.last('policy.rule_set.activation_void');
  assert.deepEqual([entry.subject, (entry.data['replaces'] as JsonObject)['version'], (entry.data['active'] as JsonObject)['version']], ['rule-set:v2', 'v1', 'v3-strict']);
  assert.ok(!w.ledger.types().slice(w.ledger.types().lastIndexOf('policy.rule_set.activation_void')).includes('policy.rule_set.activated'));
});

test('two first activations at the same moment: one takes effect, and the ledger says the other did not', async () => {
  const w = world();
  await w.ruleSets.store(w.shop, rules('v1'), ALICE);
  await w.ruleSets.store(w.shop, rules('v2'), ALICE);
  const results = await Promise.allSettled([w.ruleSets.bootstrap(w.shop, 'v1', ALICE), w.ruleSets.bootstrap(w.shop, 'v2', BOB)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const active = (await w.ruleSets.active(w.shop))?.version;
  const lost = active === 'v1' ? 'v2' : 'v1';
  const entries = w.ledger.entries.filter((entry) => entry.type === 'policy.rule_set.bootstrapped');
  assert.equal(entries.length, 2);
  const voided = w.ledger.last('policy.rule_set.record_void');
  assert.deepEqual([voided.subject, voided.data['record']], [`rule-set:${lost}`, entries.find((entry) => entry.subject === `rule-set:${lost}`)?.sequence]);
});

test('an approval by break-glass lasts as long as the grant, not as long as an ordinary approval', async () => {
  const w = world();
  const change = await submit(w, ALICE);
  const grant = await w.breakGlass.open(w.shop, { principal: ALICE, kind: KIND, reason: REASON, expiresInMs: MINUTE });
  const approved = await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
  assert.equal(approved.applyBy, grant.expiresAt);
  w.clock.advance(MINUTE);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'expired');
  assert.deepEqual(w.applied, []);
});

test('a change approved by break-glass is not applied after the grant was closed, by anyone else, or once the holder may no longer break glass', async () => {
  const cases: [string, (w: Fixture, grantId: string) => Promise<unknown>, Principal, string | undefined][] = [
    ['the grant was closed', (w, grantId) => w.breakGlass.close(w.shop, grantId, ALICE), ALICE, 'grant_closed'],
    ['someone else applies', async () => undefined, BOB, 'not_the_holder'],
    ['the holder lost the permission', async (w) => void w.grants.set('staff-alice', ['config.propose']), ALICE, undefined],
  ];
  for (const [name, arrange, by, reason] of cases) {
    const w = world();
    const change = await submit(w, ALICE);
    const grant = await w.breakGlass.open(w.shop, { principal: ALICE, kind: KIND, reason: REASON });
    await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
    await arrange(w, grant.id);
    const error = await rejectsWith(w.approvals.apply(w.shop, change.id, { by }), 'forbidden', name);
    if (reason) assert.equal(reasonOf(error), reason, name);
    assert.deepEqual(w.applied, [], name);
    assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'approved', name);
  }
  const w = world();
  const change = await submit(w, ALICE);
  const grant = await w.breakGlass.open(w.shop, { principal: ALICE, kind: KIND, reason: REASON });
  await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
  assert.equal((await w.approvals.apply(w.shop, change.id, { by: ALICE })).status, 'applied', 'and in time, by the holder, it is');
});

test('an application that was interrupted is found and marked failed; it is not run a second time', async () => {
  const w = world();
  const change = await submit(w, ALICE);
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  // What a process that stopped in the middle leaves behind.
  const stored = await w.storage.documents.get<JsonObject>(w.shop, CHANGES, change.id);
  await w.storage.documents.put(w.shop, CHANGES, change.id, { ...(stored?.value ?? {}), status: 'applying', applyingSince: new Date(w.clock.now()).toISOString() });
  w.clock.advance(14 * MINUTE);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'applying', 'it may still be running');
  w.clock.advance(MINUTE);
  const error = await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.match(error.message, /interrupted/);
  assert.deepEqual([(await w.approvals.get(w.shop, change.id))?.status, (await w.approvals.get(w.shop, change.id))?.failure], ['failed', 'interrupted']);
  assert.equal(w.ledger.last('approval.apply_failed').data['failure'], 'interrupted');
  assert.deepEqual(w.applied, []);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
});

test('a request whose stored subject no longer fits its content is not applied', async () => {
  const w = world();
  const change = await submit(w, ALICE);
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  // The content and its digest are untouched; only what the request says it is about was changed.
  (w.storage.document('demo-shop', CHANGES, change.id)?.value as { subject: string }).subject = 'settings:harmless';
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'integrity_failed');
  assert.deepEqual(w.applied, []);
});

test('an application that outlasts its takeover and finishes after all is recorded as having taken effect late', async () => {
  const f = fixture();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => void (release = resolve));
  const applied: string[] = [];
  f.approvals.register({ kind: KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: false, subjectOf: () => 'settings:greeting', apply: async (_scope, change) => {
    if (applied.length === 0) await gate;
    applied.push(change.id);
  } });
  const slow = await submit(f, ALICE);
  await f.approvals.decide(f.shop, slow.id, { checker: BOB, approve: true });
  const first = f.approvals.apply(f.shop, slow.id, { by: ALICE }).then(() => 'applied', (error: { code?: string }) => String(error.code));
  for (let n = 0; n < 50; n += 1) await new Promise((resolve) => setImmediate(resolve));
  f.clock.advance(16 * MINUTE);
  await rejectsWith(f.approvals.apply(f.shop, slow.id, { by: ALICE }), 'conflict');
  assert.equal((await f.approvals.get(f.shop, slow.id))?.status, 'failed');
  release();
  assert.equal(await first, 'conflict');
  assert.deepEqual(applied, [slow.id], 'the slow application did make its change');
  const late = f.ledger.last('approval.applied_late');
  assert.deepEqual([late.subject, late.data['id'], late.data['status']], [`change:${slow.id}`, slow.id, 'failed']);
  assert.ok(!f.ledger.entries.some((entry) => entry.type === 'approval.applied'));
});
