/** A rule set with anything wrong in it is refused whole when it is loaded: nothing is left to fail open later. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformError, type JsonObject } from '@ameen/kernel';
import { OPERATORS, checkRuleSet, loadRuleSet, type RuleSetIssue } from '../src/index.js';

const rule = (when: unknown, extra: JsonObject = {}): JsonObject => ({ id: 'r1', when: when as JsonObject, effect: 'deny', ...extra });
const set = (extra: JsonObject = {}, rules: readonly JsonObject[] = []): JsonObject => ({ schema: 1, version: 'v1', rules, ...extra });
const cmp = (field: string, op: string, value: unknown): JsonObject => ({ field, op, value } as JsonObject);
const paths = (issues: readonly RuleSetIssue[]): string[] => issues.map((issue) => issue.path);

test('the operator set is fixed', () => {
  assert.deepEqual([...OPERATORS], ['eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'between', 'exists', 'starts_with', 'ends_with', 'contains', 'time_between']);
  assert.ok(Object.isFrozen(OPERATORS));
});

test('a valid rule set loads, frozen, with a digest of exactly its content', () => {
  const input = set({ timeZone: 'Asia/Dubai', defaultEffect: 'escalate' }, [
    rule({ all: [cmp('args.total', 'gt', '100.00'), { not: cmp('customer.authLevel', 'gte', 'authenticated') }, { any: [cmp('time.clock', 'time_between', ['22:00', '06:00']), cmp('channel.kind', 'in', ['web', 'voice'])] }] }),
    { id: 'r2', when: cmp('action.riskTier', 'gte', 'high'), effect: 'confirm', confirmation: { expiresInMs: 60_000, dualControl: true }, reason: { code: 'high_risk', message: 'High risk actions are confirmed.' } },
    { id: 'r3', when: cmp('amount.value', 'between', ['0', '50']), effect: 'step_up', requiredAuthLevel: 'step_up' },
    { id: 'r4', when: cmp('context.mandate.id', 'exists', true), effect: 'escalate', queue: 'supervisors' },
  ]);
  const loaded = loadRuleSet(input);
  assert.match(loaded.digest, /^sha-256:[A-Za-z0-9_-]{43}$/);
  assert.equal(loaded.policyVersion, `v1@${loaded.digest}`);
  assert.ok(Object.isFrozen(loaded.content.rules[0]));
  // Key order is not content; a changed value is.
  assert.equal(loadRuleSet({ rules: input['rules'] as never, defaultEffect: 'escalate', version: 'v1', timeZone: 'Asia/Dubai', schema: 1 }).digest, loaded.digest);
  assert.notEqual(loadRuleSet({ ...input, defaultEffect: 'deny' }).digest, loaded.digest);
});

const INVALID: readonly [name: string, input: unknown, path: string][] = [
  ['not an object', [], '$'],
  ['unknown top-level key', set({ rulez: [] }), '$.rulez'],
  ['wrong schema', set({ schema: 2 }), '$.schema'],
  ['no version', { schema: 1, rules: [] }, '$.version'],
  ['version with a slash', set({ version: 'a/b' }), '$.version'],
  ['rules not a list', set({ rules: {} }), '$.rules'],
  ['allow as the default', set({ defaultEffect: 'allow' }), '$.defaultEffect'],
  ['confirm as the default', set({ defaultEffect: 'confirm' }), '$.defaultEffect'],
  ['unknown time zone', set({ timeZone: 'Mars/Olympus' }), '$.timeZone'],
  ['time field without a zone', set({}, [rule(cmp('time.hour', 'gte', 22))]), '$.timeZone'],
  ['unknown rule key', set({}, [rule(cmp('args.a', 'eq', 1), { then: 'allow' })]), '$.rules[0].then'],
  ['unknown effect', set({}, [rule(cmp('args.a', 'eq', 1), { effect: 'permit' })]), '$.rules[0].effect'],
  ['rule id with capitals', set({}, [rule(cmp('args.a', 'eq', 1), { id: 'Rule One' })]), '$.rules[0].id'],
  ['duplicate rule id', set({}, [rule(cmp('args.a', 'eq', 1)), rule(cmp('args.b', 'eq', 1))]), '$.rules[1].id'],
  ['unknown operator', set({}, [rule(cmp('args.a', 'matches', '.*'))]), '$.rules[0].when.op'],
  ['operator from the prototype', set({}, [rule(cmp('args.a', 'constructor', 1))]), '$.rules[0].when.op'],
  ['unknown root', set({}, [rule(cmp('tenant.id', 'eq', 'x'))]), '$.rules[0].when.field'],
  ['unknown fixed field', set({}, [rule(cmp('customer.email', 'eq', 'x'))]), '$.rules[0].when.field'],
  ['bare root', set({}, [rule(cmp('args', 'exists', true))]), '$.rules[0].when.field'],
  ['path with a bracket', set({}, [rule(cmp('args.items[0]', 'exists', true))]), '$.rules[0].when.field'],
  ['field that is not a text', set({}, [rule(cmp(7 as never, 'eq', 1))]), '$.rules[0].when.field'],
  ['missing value', set({}, [rule({ field: 'args.a', op: 'eq' })]), '$.rules[0].when.value'],
  ['unknown comparison key', set({}, [rule({ field: 'args.a', op: 'eq', value: 1, flags: 'i' })]), '$.rules[0].when.flags'],
  ['condition that is a text', set({}, [rule('args.a == 1')]), '$.rules[0].when'],
  ['empty all', set({}, [rule({ all: [] })]), '$.rules[0].when.all'],
  ['all with a sibling key', set({}, [rule({ all: [cmp('args.a', 'eq', 1)], field: 'args.a' })]), '$.rules[0].when.all'],
  ['exists with a text', set({}, [rule(cmp('args.a', 'exists', 'yes'))]), '$.rules[0].when.value'],
  ['eq with an object', set({}, [rule(cmp('args.a', 'eq', { x: 1 }))]), '$.rules[0].when.value'],
  ['eq with null', set({}, [rule(cmp('args.a', 'eq', null))]), '$.rules[0].when.value'],
  ['eq with a float that is not exact', set({}, [rule(cmp('args.a', 'eq', 0.1 + 0.2))]), '$.rules[0].when.value'],
  ['auth level that does not exist', set({}, [rule(cmp('customer.authLevel', 'eq', 'verified'))]), '$.rules[0].when.value'],
  ['risk tier that does not exist', set({}, [rule(cmp('action.riskTier', 'gte', 'severe'))]), '$.rules[0].when.value'],
  ['order on a text field', set({}, [rule(cmp('channel.kind', 'gt', 'a'))]), '$.rules[0].when.value'],
  ['gt with a word', set({}, [rule(cmp('args.total', 'gt', 'much'))]), '$.rules[0].when.value'],
  ['amount compared with a word', set({}, [rule(cmp('amount.value', 'lte', 'ten'))]), '$.rules[0].when.value'],
  ['in with no values', set({}, [rule(cmp('args.a', 'in', []))]), '$.rules[0].when.value'],
  ['in with a text', set({}, [rule(cmp('args.a', 'in', 'web'))]), '$.rules[0].when.value'],
  ['in with a bad member', set({}, [rule(cmp('customer.authLevel', 'in', ['identified', 'root']))]), '$.rules[0].when.value[1]'],
  ['between with one bound', set({}, [rule(cmp('args.a', 'between', ['1']))]), '$.rules[0].when.value'],
  ['between upside down', set({}, [rule(cmp('args.a', 'between', ['10', '1']))]), '$.rules[0].when.value'],
  ['starts_with on a number field', set({ timeZone: 'UTC' }, [rule(cmp('time.hour', 'starts_with', '1'))]), '$.rules[0].when.value'],
  ['starts_with an empty text', set({}, [rule(cmp('args.a', 'starts_with', ''))]), '$.rules[0].when.value'],
  ['time_between on another field', set({ timeZone: 'UTC' }, [rule(cmp('time.hour', 'time_between', ['22:00', '06:00']))]), '$.rules[0].when.value'],
  ['time_between with a bad time', set({ timeZone: 'UTC' }, [rule(cmp('time.clock', 'time_between', ['22:00', '24:00']))]), '$.rules[0].when.value'],
  ['time_between with no length', set({ timeZone: 'UTC' }, [rule(cmp('time.clock', 'time_between', ['09:00', '09:00']))]), '$.rules[0].when.value'],
  ['clock compared with eq', set({ timeZone: 'UTC' }, [rule(cmp('time.clock', 'eq', '09:00'))]), '$.rules[0].when.value'],
  ['confirmation terms on a deny rule', set({}, [rule(cmp('args.a', 'eq', 1), { confirmation: {} })]), '$.rules[0].confirmation'],
  ['required level on a deny rule', set({}, [rule(cmp('args.a', 'eq', 1), { requiredAuthLevel: 'step_up' })]), '$.rules[0].requiredAuthLevel'],
  ['step up to anonymous', set({}, [rule(cmp('args.a', 'eq', 1), { effect: 'step_up', requiredAuthLevel: 'anonymous' })]), '$.rules[0].requiredAuthLevel'],
  ['queue on a deny rule', set({}, [rule(cmp('args.a', 'eq', 1), { queue: 'q' })]), '$.rules[0].queue'],
  ['reason code with spaces', set({}, [rule(cmp('args.a', 'eq', 1), { reason: { code: 'too much' } })]), '$.rules[0].reason.code'],
  ['amount field outside args', set({ amount: { field: 'customer.id' } }), '$.amount.field'],
  ['limit of an unknown kind', set({ limits: [{ id: 'l1', kind: 'quota', actions: ['*'] }] }), '$.limits[0].kind'],
  ['ceiling as a number', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: ['*'], max: 5000 }] }), '$.limits[0].max'],
  ['negative ceiling', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: ['*'], max: '-1' }] }), '$.limits[0].max'],
  ['ceiling with a velocity key', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: ['*'], max: '1', maxCount: 2 }] }), '$.limits[0].maxCount'],
  ['limit with no actions', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: [], max: '1' }] }), '$.limits[0].actions'],
  ['limit with a star in the middle', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: ['a*b'], max: '1' }] }), '$.limits[0].actions'],
  ['limit that allows', set({ limits: [{ id: 'l1', kind: 'ceiling', actions: ['*'], max: '1', effect: 'allow' }] }), '$.limits[0].effect'],
  ['velocity without a count', set({ limits: [{ id: 'l1', kind: 'velocity', actions: ['*'], per: 'customer', windowSeconds: 60 }] }), '$.limits[0].maxCount'],
  ['velocity with a zero period', set({ limits: [{ id: 'l1', kind: 'velocity', actions: ['*'], per: 'customer', windowSeconds: 0, maxCount: 1 }] }), '$.limits[0].windowSeconds'],
  ['velocity per something else', set({ limits: [{ id: 'l1', kind: 'velocity', actions: ['*'], per: 'device', windowSeconds: 60, maxCount: 1 }] }), '$.limits[0].per'],
  ['limit id used by a rule', set({ limits: [{ id: 'r1', kind: 'ceiling', actions: ['*'], max: '1' }] }, [rule(cmp('args.a', 'eq', 1))]), '$.limits[0].id'],
];

for (const [name, input, path] of INVALID) {
  test(`load error: ${name}`, () => {
    assert.ok(paths(checkRuleSet(input)).includes(path), `expected an issue at ${path}, got ${JSON.stringify(checkRuleSet(input))}`);
    assert.throws(() => loadRuleSet(input), (error) => error instanceof PlatformError && error.code === 'validation_failed' && Array.isArray(error.details?.['issues']));
  });
}

test('conditions cannot nest or grow without bound', () => {
  let deep: JsonObject = cmp('args.a', 'eq', 1);
  for (let level = 0; level < 9; level += 1) deep = { not: deep };
  assert.ok(checkRuleSet(set({}, [rule(deep)])).some((issue) => issue.message.includes('nest')));
  const wide = { any: Array.from({ length: 65 }, () => cmp('args.a', 'eq', 1)) };
  assert.ok(paths(checkRuleSet(set({}, [rule(wide)]))).includes('$.rules[0].when.any'));
  const many = Array.from({ length: 501 }, (_, index) => rule(cmp('args.a', 'eq', 1), { id: `r${index}` }));
  assert.ok(paths(checkRuleSet(set({}, many))).includes('$.rules'));
});

test('every issue is reported, up to a bound, and none for a valid set', () => {
  assert.deepEqual(checkRuleSet(set({}, [rule(cmp('args.a', 'eq', 1))])), []);
  const broken = set({ schema: 3, defaultEffect: 'allow' }, [rule(cmp('nope.a', 'like', 1), { effect: 'maybe' })]);
  assert.deepEqual(paths(checkRuleSet(broken)).sort(), ['$.defaultEffect', '$.rules[0].effect', '$.rules[0].when.field', '$.rules[0].when.op', '$.schema']);
  const flood = Array.from({ length: 300 }, (_, index) => rule(cmp('nope.a', 'eq', 1), { id: `r${index}` }));
  assert.equal(checkRuleSet(set({}, flood)).length, 100);
});
