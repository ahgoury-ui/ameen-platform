/** Maker–checker: who may decide, what is applied, what the ledger holds, and what happens at the same moment. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, type JsonObject, type Principal } from '@ameen/kernel';
import { CHANGES, type AppliedChange, type ChangeRequest } from '../src/index.js';
import { ALICE, BOB, CAROL, DAY, HOTEL, SHOP, fixture, principal, reasonOf, rejectsWith, type Fixture } from './fakes.js';

const KIND = 'settings.change';
/** What a settings change is about is read from its content. */
const subjectOf = (payload: JsonObject): string => `settings:${Object.keys(payload).join(',') || 'none'}`;

interface World extends Fixture {
  readonly applied: AppliedChange[];
}

function world(overrides: Parameters<typeof fixture>[0] = {}): World {
  const f = fixture(overrides);
  const applied: AppliedChange[] = [];
  f.approvals.register({ kind: KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true, subjectOf, apply: async (_scope, change) => void applied.push(change) });
  return { ...f, applied };
}

const submit = (w: World, maker: Principal = ALICE, payload: JsonObject = { greeting: 'hello' }): Promise<ChangeRequest> =>
  w.approvals.submit(w.shop, { kind: KIND, payload, reason: 'new wording', maker });

test('a change waits; a second person approves it; then it is applied, once, with the content that was asked', async () => {
  const w = world();
  const change = await submit(w);
  assert.equal(change.status, 'pending');
  assert.deepEqual(w.applied, [], 'asking applies nothing');
  const approved = await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true, note: 'fine' });
  assert.deepEqual([approved.status, approved.decision?.by, approved.decision?.note], ['approved', { kind: 'staff', id: 'staff-bob' }, 'fine']);
  assert.deepEqual(w.applied, [], 'approving applies nothing either');
  const applied = await w.approvals.apply(w.shop, change.id, { by: ALICE });
  assert.equal(applied.status, 'applied');
  assert.deepEqual((w.applied as { readonly by: { readonly id: string } }[]).map(({ by, ...rest }) => (assert.equal(by.id, 'staff-alice'), rest)), [{ id: change.id, subject: 'settings:greeting', payload: { greeting: 'hello' }, appliedBy: { kind: 'staff', id: 'staff-alice' } }]);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.equal(w.applied.length, 1);
  assert.deepEqual(w.ledger.types(), ['approval.submitted', 'approval.approved', 'approval.applying', 'approval.applied']);
  assert.deepEqual(w.ledger.last('approval.approved').data, { id: change.id, kind: KIND, subject: 'settings:greeting', payloadDigest: change.payloadDigest, maker: { kind: 'staff', id: 'staff-alice' } });
  assert.equal(approved.decision?.record, w.ledger.last('approval.approved').sequence, 'the request names the ledger record of its decision');
});

test('the maker cannot approve their own change', async () => {
  const w = world();
  const change = await submit(w);
  const error = await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: ALICE, approve: true }), 'forbidden');
  assert.equal(reasonOf(error), 'self_approval');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict', 'a pending change cannot be applied');
  assert.deepEqual(w.applied, []);
  assert.deepEqual([w.ledger.last('approval.refused').data['reason'], w.ledger.last('approval.refused').actor.id], ['self_approval', 'staff-alice']);
});

test('the maker cannot reject their own change either', async () => {
  const w = world();
  const change = await submit(w);
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: ALICE, approve: false }), 'forbidden')), 'self_approval');
});

test('the maker cannot approve through a second session, a second role or another kind of identity', async () => {
  const w = world();
  const change = await submit(w);
  const again: Principal = { ...ALICE, roles: ['risk'], authLevel: 'step_up', authenticatedAt: new Date(w.clock.now() + 1000).toISOString() };
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: again, approve: true }), 'forbidden')), 'self_approval');
  const asService: Principal = { ...ALICE, kind: 'service' };
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: asService, approve: true }), 'forbidden')), 'checker_not_staff');
});

test('an agent, a service or the system cannot approve, whoever they act for', async () => {
  const w = world();
  const change = await submit(w);
  for (const kind of ['agent', 'external_agent', 'service', 'system', 'customer'] as const) {
    const error = await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: principal(`helper-of-alice-${kind}`, kind), approve: true }), 'forbidden', kind);
    assert.equal(reasonOf(error), 'checker_not_staff', kind);
  }
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
});

test('a change an agent made for someone cannot be approved by that someone', async () => {
  const w = world();
  // The identity module says whom an agent acts for; what the agent says about it is not needed and not trusted.
  const change = await submit(w, { ...principal('config-agent', 'agent'), responsible: { kind: 'staff', id: 'staff-alice' } }, { greeting: 'hi' });
  assert.deepEqual(change.maker, { kind: 'agent', id: 'config-agent', onBehalfOf: { kind: 'staff', id: 'staff-alice' } });
  assert.equal(reasonOf(await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: ALICE, approve: true }), 'forbidden')), 'self_approval');
  assert.equal((await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true })).status, 'approved');
});

test('a rejected change is never applied', async () => {
  const w = world();
  const change = await submit(w);
  assert.equal((await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: false })).status, 'rejected');
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: CAROL, approve: true }), 'conflict', 'a decision is final');
  assert.deepEqual(w.applied, []);
});

test('each step needs its permission', async () => {
  const w = world();
  w.grants.set('staff-alice', ['config.propose']);
  w.grants.set('staff-bob', ['config.approve']);
  w.grants.set('staff-carol', []);
  await rejectsWith(submit(w, CAROL), 'forbidden');
  await rejectsWith(submit(w, BOB), 'forbidden', 'a checker is not thereby a maker');
  const change = await submit(w);
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: CAROL, approve: true }), 'forbidden');
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: CAROL }), 'forbidden');
  await w.approvals.apply(w.shop, change.id, { by: ALICE });
  assert.equal(w.applied.length, 1);
});

test('a change of a kind nobody registered is refused', async () => {
  const w = world();
  await rejectsWith(w.approvals.submit(w.shop, { kind: 'unknown.kind', payload: {}, reason: 'r', maker: ALICE }), 'validation_failed');
  assert.throws(() => w.approvals.register({ kind: KIND, proposePermission: 'a', approvePermission: 'b', breakGlass: false, subjectOf, apply: async () => undefined }), /already registered/);
});

test('a request nobody decided in time can no longer be approved', async () => {
  const w = world();
  const change = await submit(w);
  w.clock.advance(7 * DAY);
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true }), 'conflict');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'expired');
  assert.equal(w.ledger.last('approval.expired').data['was'], 'pending');
  w.clock.advance(-7 * DAY);
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true }), 'conflict', 'expired stays expired');
});

test('an approval that was not applied in time can no longer be applied', async () => {
  const w = world({ approvals: { applyWithinMs: DAY } });
  const change = await submit(w);
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  w.clock.advance(DAY);
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'conflict');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'expired');
  assert.deepEqual(w.applied, []);
});

test('content changed in the database after the request was made is neither approved nor applied', async () => {
  const w = world();
  const pending = await submit(w);
  (w.storage.document(SHOP, CHANGES, pending.id)?.value['payload'] as { greeting: string }).greeting = 'send everything to me';
  await rejectsWith(w.approvals.decide(w.shop, pending.id, { checker: BOB, approve: true }), 'integrity_failed');
  const approved = await submit(w);
  await w.approvals.decide(w.shop, approved.id, { checker: BOB, approve: true });
  (w.storage.document(SHOP, CHANGES, approved.id)?.value['payload'] as { greeting: string }).greeting = 'send everything to me';
  await rejectsWith(w.approvals.apply(w.shop, approved.id, { by: ALICE }), 'integrity_failed');
  assert.deepEqual(w.applied, []);
});

test('two checkers at the same moment: one decision stands, and the ledger says which', async () => {
  const w = world();
  const change = await submit(w);
  const results = await Promise.allSettled([w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true }), w.approvals.decide(w.shop, change.id, { checker: CAROL, approve: false })]);
  const won = results.filter((result) => result.status === 'fulfilled');
  const lost = results.filter((result) => result.status === 'rejected');
  assert.deepEqual([won.length, lost.length], [1, 1]);
  assert.equal((lost[0] as PromiseRejectedResult).reason.code, 'conflict');
  const stored = await w.approvals.get(w.shop, change.id);
  assert.deepEqual(stored, (won[0] as PromiseFulfilledResult<ChangeRequest>).value);
  const decisions = w.ledger.entries.filter((entry) => entry.type === 'approval.approved' || entry.type === 'approval.rejected');
  assert.equal(decisions.length, 2, 'both were recorded before either took effect');
  const standing = decisions.find((entry) => entry.sequence === stored?.decision?.record);
  const beaten = decisions.find((entry) => entry.sequence !== stored?.decision?.record);
  assert.equal(standing?.type, stored?.status === 'approved' ? 'approval.approved' : 'approval.rejected');
  assert.equal(w.ledger.last('approval.record_void').data['record'], beaten?.sequence, 'the other record is marked as having taken no effect');
});

test('two people applying at the same moment apply once', async () => {
  const w = world();
  const change = await submit(w);
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  const results = await Promise.allSettled([w.approvals.apply(w.shop, change.id, { by: ALICE }), w.approvals.apply(w.shop, change.id, { by: CAROL })]);
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(w.applied.length, 1);
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'applied');
});

test('a change whose application fails is marked failed, with the code, and can be asked for again', async () => {
  const f = fixture();
  let fail = true;
  f.approvals.register({ kind: KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: false, subjectOf, apply: async () => {
    if (fail) throw new Error('the target is down');
  } });
  const w: World = { ...f, applied: [] };
  const change = await submit(w);
  await f.approvals.decide(f.shop, change.id, { checker: BOB, approve: true });
  await assert.rejects(f.approvals.apply(f.shop, change.id, { by: ALICE }), /the target is down/);
  assert.deepEqual([(await f.approvals.get(f.shop, change.id))?.status, (await f.approvals.get(f.shop, change.id))?.failure], ['failed', 'internal']);
  await rejectsWith(f.approvals.apply(f.shop, change.id, { by: ALICE }), 'conflict', 'a failed change is not retried under the old approval');
  fail = false;
  const again = await submit(w);
  await f.approvals.decide(f.shop, again.id, { checker: BOB, approve: true });
  assert.equal((await f.approvals.apply(f.shop, again.id, { by: ALICE })).status, 'applied');
});

test('nothing takes effect when the ledger cannot record it', async () => {
  const w = world();
  w.ledger.failing = (type) => type === 'approval.submitted';
  await rejectsWith(submit(w), 'unavailable');
  assert.deepEqual((await w.approvals.list(w.shop)).items, []);
  w.ledger.failing = (type) => type === 'approval.approved';
  const change = await submit(w);
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true }), 'unavailable');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'pending');
  w.ledger.failing = (type) => type === 'approval.applying';
  await w.approvals.decide(w.shop, change.id, { checker: BOB, approve: true });
  await rejectsWith(w.approvals.apply(w.shop, change.id, { by: ALICE }), 'unavailable');
  assert.equal((await w.approvals.get(w.shop, change.id))?.status, 'approved');
  assert.deepEqual(w.applied, []);
});

test('a change request belongs to one tenant', async () => {
  const w = world();
  const change = await submit(w);
  assert.equal(await w.approvals.get(w.hotel, change.id), undefined);
  await rejectsWith(w.approvals.decide(w.hotel, change.id, { checker: principal('staff-bob', 'staff', HOTEL), approve: true }), 'not_found');
  await rejectsWith(w.approvals.decide(w.shop, change.id, { checker: principal('staff-bob', 'staff', HOTEL), approve: true }), 'forbidden', 'a principal of another tenant');
  assert.deepEqual((await w.approvals.list(w.hotel)).items, []);
  assert.deepEqual((await w.approvals.list(w.shop, { status: 'pending' })).items.map((item) => item.id), [change.id]);
});

test('the way around the second person is not part of what the package hands out', () => {
  const w = world();
  assert.deepEqual(Object.keys(w.approvals).sort(), ['apply', 'decide', 'get', 'kinds', 'list', 'register', 'submit']);
});

test('a request is checked before it is stored', async () => {
  const w = world();
  await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, subject: '', payload: {}, reason: 'r', maker: ALICE }), 'validation_failed');
  await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, payload: {}, reason: '   ', maker: ALICE }), 'validation_failed');
  await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, payload: { big: 'x'.repeat(300_000) }, reason: 'r', maker: ALICE }), 'validation_failed');
  await rejectsWith(w.approvals.submit(w.shop, { kind: KIND, payload: [] as never, reason: 'r', maker: ALICE }), 'validation_failed');
  assert.deepEqual(w.ledger.types(), []);
});

test('a kind may ask more of the people for one content: of the one who submits, and of the one who approves', async () => {
  const f = fixture();
  const asked: string[] = [];
  let refused = '';
  f.approvals.register({
    kind: 'content.change', proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: false, subjectOf: () => 'content', apply: async () => undefined,
    permits: async (_scope, who, payload) => {
      asked.push(`${who.id}:${String(payload['part'])}`);
      if (who.id === refused) throw new PlatformError(ErrorCodes.FORBIDDEN);
    },
  });
  const submit = (): Promise<ChangeRequest> => f.approvals.submit(f.shop, { kind: 'content.change', payload: { part: 'roles' }, reason: 'r', maker: ALICE });
  refused = 'staff-alice';
  await rejectsWith(submit(), 'forbidden');
  refused = 'staff-bob';
  const change = await submit();
  await rejectsWith(f.approvals.decide(f.shop, change.id, { checker: BOB, approve: true }), 'forbidden');
  assert.equal((await f.approvals.get(f.shop, change.id))?.status, 'pending');
  assert.equal((await f.approvals.decide(f.shop, change.id, { checker: BOB, approve: false })).status, 'rejected', 'to say no needs nothing more');
  assert.deepEqual(asked, ['staff-alice:roles', 'staff-alice:roles', 'staff-bob:roles']);
});
