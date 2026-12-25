/** Break-glass: what it replaces (the wait), what it never replaces, and that it is recorded before it acts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Principal } from '@ameen/kernel';
import { ACTIVATE_KIND, GRANTS, type AppliedChange, type BreakGlassGrant, type ChangeRequest } from '../src/index.js';
import { ALICE, BOB, HOUR, MINUTE, SHOP, activateFirst, fixture, principal, reasonOf, rejectsWith, request, type Fixture } from './fakes.js';

const KIND = 'settings.change';
const STRICT = 'roles.change';
const subjectOf = (payload: JsonObject): string => `settings:${Object.keys(payload).join(',') || 'none'}`;
const REASON = 'Outage INC-42: the greeting blocks every chat and no checker is on shift.';

interface World extends Fixture {
  readonly applied: AppliedChange[];
}

function world(overrides: Parameters<typeof fixture>[0] = {}): World {
  const f = fixture(overrides);
  const applied: AppliedChange[] = [];
  const apply = async (_scope: unknown, change: AppliedChange): Promise<void> => void applied.push(change);
  f.approvals.register({ kind: KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true, subjectOf, apply });
  f.approvals.register({ kind: STRICT, proposePermission: 'roles.manage', approvePermission: 'roles.manage', breakGlass: false, subjectOf, apply });
  return { ...f, applied };
}

const submit = (w: World, maker: Principal = ALICE, kind = KIND, payload: JsonObject = { greeting: 'hello' }): Promise<ChangeRequest> =>
  w.approvals.submit(w.shop, { kind, payload, reason: 'fix', maker });
const open = (w: World, over: Partial<Parameters<World['breakGlass']['open']>[1]> = {}): Promise<BreakGlassGrant> =>
  w.breakGlass.open(w.shop, { principal: ALICE, kind: KIND, reason: REASON, ...over });

test('with a grant the maker goes ahead alone, and the ledger holds the opening and the use before the change', async () => {
  const w = world();
  const change = await submit(w);
  const grant = await open(w);
  assert.deepEqual([grant.uses, grant.maxUses, grant.expiresAt], [0, 1, new Date(w.clock.now() + HOUR).toISOString()]);
  const approved = await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
  assert.deepEqual([approved.status, approved.decision?.breakGlassId, approved.decision?.by], ['approved', grant.id, { kind: 'staff', id: 'staff-alice' }]);
  await w.approvals.apply(w.shop, change.id, { by: ALICE });
  assert.equal(w.applied.length, 1);
  assert.deepEqual(w.ledger.types(), ['approval.submitted', 'break_glass.opened', 'break_glass.used', 'approval.applying', 'approval.applied']);
  assert.deepEqual(w.ledger.last('break_glass.opened').data, { id: grant.id, kind: KIND, subject: null, reason: REASON, expiresAt: grant.expiresAt, maxUses: 1 });
  assert.deepEqual(w.ledger.last('break_glass.used').data, { grant: grant.id, change: change.id, kind: KIND, payloadDigest: change.payloadDigest, reason: REASON, expiresAt: grant.expiresAt });
  assert.equal(approved.decision?.record, w.ledger.last('break_glass.used').sequence);
});

test('a use that cannot be recorded does not happen', async () => {
  const w = world();
  const change = await submit(w);
  const grant = await open(w);
  w.ledger.failing = (type) => type === 'break_glass.used';
  await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'unavailable');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
  assert.equal((await w.breakGlass.get(w.shop, grant.id))?.uses, 0);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.deepEqual(w.applied, []);
});

test('a grant that cannot be recorded is not opened', async () => {
  const w = world();
  w.ledger.failing = (type) => type === 'break_glass.opened';
  await rejectsWith(open(w), 'unavailable');
  assert.ok(!w.storage.calls.includes('documents.put'));
});

test('a reason is mandatory', async () => {
  const w = world();
  for (const reason of ['', 'urgent', '          ', undefined as never, 'x'.repeat(2001)]) await rejectsWith(open(w, { reason }), 'validation_failed', String(reason).slice(0, 12));
  assert.deepEqual(w.ledger.types(), []);
});

test('a grant runs out', async () => {
  const w = world();
  const change = await submit(w);
  const grant = await open(w, { expiresInMs: 10 * MINUTE });
  w.clock.advance(10 * MINUTE);
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'forbidden')), 'grant_expired');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
  assert.equal(w.ledger.last('break_glass.refused').data['reason'], 'grant_expired');
});

test('a grant lasts from a minute to the configured maximum, and no longer', async () => {
  const w = world({ breakGlass: { maxMs: 2 * HOUR } });
  for (const expiresInMs of [0, 59_999, 2 * HOUR + 1, 1.5, Number.NaN, Infinity]) await rejectsWith(open(w, { expiresInMs }), 'validation_failed', String(expiresInMs));
  assert.equal((await open(w, { expiresInMs: 2 * HOUR })).expiresAt, new Date(w.clock.now() + 2 * HOUR).toISOString());
});

test('a grant covers as many changes as it says, and no more', async () => {
  const w = world();
  const [first, second, third] = [await submit(w), await submit(w), await submit(w)];
  const grant = await open(w, { maxUses: 2 });
  await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: first.id });
  await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: second.id });
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: third.id }), 'forbidden')), 'grant_used_up');
  for (const maxUses of [0, 11, 1.5]) await rejectsWith(open(w, { maxUses }), 'validation_failed');
});

test('two uses of a single-use grant at the same moment: one change goes ahead', async () => {
  const w = world();
  const [first, second] = [await submit(w), await submit(w)];
  const grant = await open(w);
  const results = await Promise.allSettled([first, second].map((change) => w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id })));
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  const statuses = [(await w.approvals.get(w.shop, first.id))?.status, (await w.approvals.get(w.shop, second.id))?.status].sort();
  assert.deepEqual(statuses, ['approved', 'pending']);
  assert.equal((await w.breakGlass.get(w.shop, grant.id))?.uses, 1);
  assert.equal(w.ledger.types().filter((type) => type === 'break_glass.record_void').length, 1, 'the record of the use that did not happen is marked');
});

test('only the person who opened a grant can use it, and only on their own change', async () => {
  const w = world();
  const [mine, theirs] = [await submit(w, ALICE), await submit(w, BOB)];
  const grant = await open(w);
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: BOB, changeId: theirs.id }), 'forbidden')), 'not_the_holder');
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: theirs.id }), 'forbidden')), 'not_own_change');
  assert.equal((await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: mine.id })).status, 'approved');
});

test('a grant is for one kind of change, and for one subject when it names one', async () => {
  const w = world();
  w.approvals.register({ kind: 'other.change', proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true, subjectOf, apply: async () => undefined });
  const other = await submit(w, ALICE, 'other.change');
  const elsewhere = await submit(w, ALICE, KIND, { footer: 'bye' });
  const grant = await open(w, { subject: 'settings:greeting', maxUses: 5 });
  for (const change of [other, elsewhere]) assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'forbidden')), 'grant_does_not_cover');
});

test('break-glass needs its own permission, at opening and again at every use', async () => {
  const w = world();
  w.grants.set('staff-bob', ['config.propose', 'config.approve']);
  await rejectsWith(open(w, { principal: BOB }), 'forbidden');
  const change = await submit(w);
  const grant = await open(w);
  w.grants.set('staff-alice', ['config.propose']);
  await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'forbidden', 'the permission was taken away in between');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
});

test('break-glass does not replace the permission to make the change', async () => {
  const w = world();
  w.grants.set('staff-alice', ['break_glass.use']);
  await rejectsWith(open(w), 'forbidden');
});

test('some kinds of change always need a second person', async () => {
  const w = world();
  assert.equal(reasonOf(await rejectsWith(open(w, { kind: STRICT }), 'forbidden')), 'kind_excluded');
  await rejectsWith(open(w, { kind: 'unknown.kind' }), 'validation_failed');
});

test('only a member of staff can break glass', async () => {
  const w = world();
  for (const kind of ['agent', 'service', 'system'] as const) assert.equal(reasonOf(await rejectsWith(open(w, { principal: principal('robot', kind) }), 'forbidden')), 'holder_not_staff');
});

test('break-glass does not get changed content, an expired request or a decided request through', async () => {
  const w = world();
  const grant = await open(w, { maxUses: 5 });
  const tampered = await submit(w);
  (w.storage.document(SHOP, 'policy.changes', tampered.id)?.value['payload'] as { greeting: string }).greeting = 'other';
  await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: tampered.id }), 'integrity_failed');
  const decided = await submit(w);
  await w.approvals.decide(w.shop, decided.id, { checker: BOB, approve: false });
  await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: decided.id }), 'conflict');
  assert.equal((await w.breakGlass.get(w.shop, grant.id))?.uses, 0);
});

test('a closed grant is of no use', async () => {
  const w = world();
  const change = await submit(w);
  const grant = await open(w);
  w.grants.set('staff-bob', ['break_glass.use']);
  assert.ok((await w.breakGlass.close(w.shop, grant.id, BOB)).closedAt);
  assert.equal(reasonOf(await rejectsWith(w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id }), 'forbidden')), 'grant_closed');
  await rejectsWith(w.breakGlass.close(w.shop, grant.id, ALICE), 'conflict');
  assert.equal(w.ledger.last('break_glass.closed').actor.id, 'staff-bob');
  assert.equal(w.storage.document(SHOP, GRANTS, grant.id)?.value['reason'], REASON);
});

test('a rule set activated under break-glass is still validated, still bound by its digest, and decisions say its version', async () => {
  const w = world();
  const ALWAYS = { field: 'action.id', op: 'exists', value: true } as const;
  await activateFirst(w, { schema: 1, version: 'v1', rules: [{ id: 'all', when: ALWAYS, effect: 'allow' }] });
  const stored = await w.ruleSets.store(w.shop, { schema: 1, version: 'v2', rules: [{ id: 'none', when: ALWAYS, effect: 'deny' }] }, ALICE);
  const change = await w.ruleSets.requestActivation(w.shop, { version: 'v2', reason: 'stop everything', maker: ALICE });
  const grant = await open(w, { kind: ACTIVATE_KIND });
  await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
  await w.approvals.apply(w.shop, change.id, { by: ALICE });
  const decision = await w.engine.decide(w.shop, request());
  assert.deepEqual([decision.effect, decision.policyVersion], ['deny', `v2@${stored.digest}`]);
  assert.deepEqual((await w.ruleSets.active(w.shop))?.authority, { kind: 'approval', changeId: change.id });
});

test('a use of break-glass waits for a review by someone else, once the grant is over', async () => {
  const w = world();
  const unused = await open(w);
  const change = await submit(w);
  const grant = await open(w, { maxUses: 2 });
  assert.deepEqual((await w.breakGlass.list(w.shop, { review: 'due' })).items, [], 'a grant nobody used needs no review');
  await w.breakGlass.use(w.shop, grant.id, { principal: ALICE, changeId: change.id });
  assert.deepEqual((await w.breakGlass.list(w.shop, { review: 'due' })).items.map(({ id }) => id), [grant.id]);
  const review = (principal_: Principal, id = grant.id): Promise<BreakGlassGrant> => w.breakGlass.review(w.shop, id, { principal: principal_, justified: false, note: 'The outage was over by then.' });
  await rejectsWith(review(BOB), 'conflict', undefined);
  await w.breakGlass.close(w.shop, grant.id, ALICE);
  await rejectsWith(review(ALICE), 'forbidden');
  await rejectsWith(review({ ...principal('key-1', 'service'), responsible: { kind: 'staff', id: 'staff-bob' } }), 'forbidden');
  await rejectsWith(review({ ...principal('staff-deputy'), responsible: { kind: 'staff', id: 'staff-alice' } }), 'forbidden');
  await rejectsWith(review(BOB, unused.id), 'conflict');
  const done = await review(BOB);
  assert.deepEqual([done.review, done.reviewed?.by.id, done.reviewed?.justified], ['done', 'staff-bob', false]);
  assert.equal(w.ledger.last('break_glass.reviewed').data?.['justified'], false);
  assert.deepEqual((await w.breakGlass.list(w.shop, { review: 'due' })).items, []);
  await rejectsWith(review(BOB), 'conflict');
  assert.equal((await w.breakGlass.list(w.shop)).items.length, 2);
});
