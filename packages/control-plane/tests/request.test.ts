/** What a request to the admin API may carry, how its endpoint is found, and what somebody sees who may not see people. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { Input, MAX_DEPTH, PAGE, assertPlain } from '../src/input.js';
import { MASKED, maskAnswer } from '../src/mask.js';
import type { Route } from '../src/route.js';
import { createMatcher } from '../src/routes.js';

const refused = { code: 'validation_failed' };

test('a request holds the fields its endpoint takes, of the right kind, and nothing else', () => {
  const shape = { name: 'text', reason: 'reason', days: 'integer?', on: 'flag?', tags: 'texts?', content: 'json?' } as const;
  const good = new Input(shape, { name: 'a', reason: '  because  ', days: '7', on: true, tags: ['x'], content: { a: [1] } });
  assert.deepEqual([good.text('name'), good.text('reason'), good.integer('days'), good.flag('on'), good.texts('tags'), good.json('content'), good.has('days')], ['a', 'because', 7, true, ['x'], { a: [1] }, true]);
  const base = { name: 'a', reason: 'because' };
  for (const wrong of [{}, { name: 'a' }, { ...base, tenantId: 'demo-bank' }, { ...base, reason: '   x ' }, { ...base, name: '' }, { ...base, name: 'x'.repeat(4097) }, { ...base, name: 7 }, { ...base, days: -1 }, { ...base, days: 1.5 }, { ...base, days: '0x10' }, { ...base, on: 'true' }, { ...base, tags: 'x' }, { ...base, tags: [1] }, { ...base, content: [] }, { ...base, content: null }, [], null, 'text']) assert.throws(() => new Input(shape, wrong), refused, JSON.stringify(wrong));
});

test('a document is a long text of a field that says so, up to a limit', () => {
  const long = 'x'.repeat(2_000_000);
  assert.equal(new Input({ document: 'document?' }, { document: long }).optionalText('document'), long);
  assert.equal(new Input({ document: 'document?' }, {}).optionalText('document'), undefined);
  for (const wrong of [`${long}x`, 7, '', null, {}]) assert.throws(() => new Input({ document: 'document?' }, { document: wrong }), refused);
});

test('names that reach into prototypes and values that nest without end are refused wherever they stand', () => {
  for (const text of ['{"content":{"__proto__":{"admin":true}}}', '{"content":{"a":[{"constructor":{"prototype":{}}}]}}', '{"__proto__":{}}']) assert.throws(() => new Input({ content: 'json?' }, JSON.parse(text)), refused, text);
  const nested = (depth: number): unknown => JSON.parse('{"a":'.repeat(depth) + '1' + '}'.repeat(depth));
  assert.doesNotThrow(() => assertPlain(nested(MAX_DEPTH)));
  assert.throws(() => assertPlain(nested(MAX_DEPTH + 1)), refused);
  assert.throws(() => assertPlain(nested(5000)), refused, 'and not with a stack that is used up');
});

test('a page has at most a hundred items', () => {
  assert.deepEqual([new Input(PAGE, {}).page(), new Input(PAGE, { limit: '100', cursor: 'x' }).page()], [{ limit: 50 }, { limit: 100, cursor: 'x' }]);
  for (const limit of [0, 101, '1000000']) assert.throws(() => new Input(PAGE, { limit }).page(), refused);
});

test('an endpoint is found by its level, method and path, and an id is taken as it is', () => {
  const route = (method: Route['method'], path: string, level: Route['level'] = 'tenant'): Route => ({ method, path, level, section: 'keys', permission: ['keys.read'], writes: false, summary: '', input: {}, run: async () => ({}) });
  const match = createMatcher([route('GET', '/things/:id'), route('GET', '/things/changes'), route('POST', '/things/:id/end'), route('GET', '/platform/x', 'platform')]);
  const found = (method: string, path: string, level: Route['level'] = 'tenant'): unknown => {
    const one = match(level, method, path);
    return typeof one === 'object' ? [one.route.path, { ...one.params }] : one;
  };
  assert.deepEqual(found('GET', '/things/changes'), ['/things/changes', {}], 'a name that is written out goes first');
  // Ids are random and begin with any letter of their alphabet.
  for (const id of ['abc', '-abc', '_abc', 'a@b:1.0']) assert.deepEqual(found('GET', `/things/${id}`), ['/things/:id', { id }]);
  for (const path of ['/things/', '/things/..', '/things/.env', '/things/a%2Fb', '/things/a b', '/things/a/b', '//things/a', '/things', '/things/' + 'x'.repeat(129)]) assert.equal(found('GET', path), undefined, path);
  assert.deepEqual([found('PUT', '/things/a'), found('GET', '/platform/x'), found('GET', '/things/a', 'platform')], ['other_method', undefined, undefined]);
});

test('what names a customer is masked wherever it stands, and digests and times stay', () => {
  const answer = {
    items: [{ id: 'dsr_1', subjectId: 'cust-1', notes: [{ text: 'called +971 50 123 4567' }], receivedAt: '2026-12-25T08:00:00.000Z' }],
    body: { actor: { kind: 'customer', id: 'cust-1' }, data: { reason: 'write to someone@demo-shop.example', args: { order: '1' }, digest: 'sha-256:0123456789012345' }, by: { kind: 'staff', id: 'alice' } },
    hash: { alg: 'sha-256', value: '4111111111111111' },
  };
  const masked = maskAnswer(answer as unknown as JsonValue) as JsonObject;
  const text = JSON.stringify(masked);
  for (const gone of ['cust-1', '971', 'someone@', '"order"']) assert.equal(text.includes(gone), false, gone);
  const [item] = masked['items'] as JsonObject[];
  assert.deepEqual([item?.['id'], item?.['subjectId'], item?.['receivedAt']], ['dsr_1', MASKED, '2026-12-25T08:00:00.000Z']);
  assert.ok(text.includes('alice') && text.includes('4111111111111111') && text.includes('sha-256:0123456789012345'));
});
