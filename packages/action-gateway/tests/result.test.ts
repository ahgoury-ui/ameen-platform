/**
 * What comes back: items of a list under other names, with their masks, and the shape an action
 * says its result has.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, type ActionBinding, type ActionDef, type JsonObject, type JsonValue, type MappingRule } from '@ameen/kernel';
import { checkMaskedSources } from '../src/hidden.js';
import { applyMapping, compileMapping, mapTree } from '../src/mapping.js';
import { compileMasks, mark, reveal } from '../src/mask.js';
import { EMAIL, LOOKUP, LOOKUP_BINDING, REFUND, connected, everythingKept, reply, tokenOf } from './fakes.js';

const invalid = { code: 'validation_failed' } as const;
const ORDERS: JsonObject = { data: { rows: [{ no: 'o-1', buyer: { mail: EMAIL }, parts: [{ s: 'a' }, { s: 'b' }] }, { no: 'o-2', buyer: { mail: null }, parts: [] }] } };
const EACH: readonly MappingRule[] = [{ to: '/orders', from: '/data/rows', each: [{ to: '/id', from: '/no' }, { to: '/contact', from: '/buyer/mail' }, { to: '/label', template: 'Order {{/no}}' }, { to: '/kind', value: 'order' }, { to: '/skus', from: '/parts', each: [{ to: '/sku', from: '/s' }] }] }];

test('a mapping gives the fields of every item other names, in order, also in a list inside a list', () => {
  assert.deepEqual(applyMapping(compileMapping(EACH), ORDERS), {
    orders: [{ id: 'o-1', contact: EMAIL, label: 'Order o-1', kind: 'order', skus: [{ sku: 'a' }, { sku: 'b' }] }, { id: 'o-2', label: 'Order o-2', kind: 'order', skus: [] }],
  });
  assert.deepEqual(applyMapping(compileMapping([{ to: '/tags', from: '', each: [{ to: '/name', from: '' }] }]), ['x', 'y']), { tags: [{ name: 'x' }, { name: 'y' }] }, 'an answer that is a list, of plain values');
  assert.deepEqual(applyMapping(compileMapping(EACH), { data: {} }), {}, 'no list, nothing written');
  assert.throws(() => applyMapping(compileMapping(EACH), { data: { rows: { no: 'o-1' } } }), invalid, 'one object where a list was said to be');
});

test('rules for items are held to the same bounds as every rule', () => {
  let nested: JsonObject = { to: '/x', from: '/x' };
  for (let level = 0; level < 5; level += 1) nested = { to: '/x', from: '/x', each: [nested] };
  const many = Array.from({ length: 60 }, (_unused, index) => ({ to: `/a${index}`, from: '/a' }));
  const cases: Record<string, JsonValue> = {
    'without from': [{ to: '/a', value: [], each: [{ to: '/b', from: '/b' }] }], 'with a template': [{ to: '/a', template: 'x', each: [{ to: '/b', from: '/b' }] }], 'empty': [{ to: '/a', from: '/a', each: [] }], 'not a list': [{ to: '/a', from: '/a', each: {} }],
    'a bad rule inside': [{ to: '/a', from: '/a', each: [{ to: '/__proto__/x', from: '/b' }] }], 'too deep': [nested], 'too many in all': Array.from({ length: 5 }, (_unused, index) => ({ to: `/l${index}`, from: '/l', each: many })),
  };
  for (const [what, rules] of Object.entries(cases)) assert.throws(() => compileMapping(rules), invalid, what);
});

test('a masked field of an item stays masked under its new name, and cannot be carried out beside its mask', () => {
  const masks = compileMasks([{ path: '/orders/*/contact', strategy: 'redact' }]);
  const mapping = compileMapping(EACH);
  assert.doesNotThrow(() => checkMaskedSources(mapping, masks));
  const seen = (rules: readonly MappingRule[], list = masks): JsonValue => reveal(mark(cryptoRegistry, list, mapTree(compileMapping(rules), mark(cryptoRegistry, list, ORDERS))));
  assert.equal(JSON.stringify(seen(EACH)).includes(EMAIL), false);

  // The same source once more, under a name without a mask: by a rule for the items, as part of a copy, and in a text.
  for (const extra of [
    [{ to: '/again', from: '/data/rows', each: [{ to: '/mail', from: '/buyer/mail' }] }],
    [{ to: '/again', from: '/data/rows' }],
    [{ to: '/first', from: '/data/rows/0/buyer' }],
    [{ to: '/again', from: '/data/rows', each: [{ to: '/text', template: 'write to {{/buyer/mail}}' }] }],
  ] as const) assert.throws(() => checkMaskedSources(compileMapping([...EACH, ...extra]), masks), invalid, JSON.stringify(extra));

  // Hidden in the system's answer under the system's name: it stays hidden wherever a rule puts it.
  const atSource = compileMasks([{ path: '/data/rows/*/buyer', strategy: 'drop' }]);
  assert.equal(JSON.stringify(seen(EACH, atSource)).includes(EMAIL), false);
  const whole = compileMasks([{ path: '/data/rows/0', strategy: 'redact' }]);
  assert.deepEqual((seen(EACH, whole) as { orders: JsonValue[] }).orders[0], '[redacted]', 'an item that is hidden whole is read by no rule');
});

const SHAPED: ActionDef = { ...LOOKUP, resultSchema: { type: 'object', required: ['id', 'status'], properties: { id: { type: 'string' }, status: { enum: ['paid', 'open'] } } } };

test('a read whose result is not what the action describes fails, and the receipt says so', async () => {
  const made = await connected();
  made.packs.actions.set(SHAPED.id, SHAPED);
  assert.equal((await made.request()).status, 'executed');
  made.system.instead = () => reply(200, { id: 'o-1', status: 'lost', customer: { email: EMAIL } });
  const outcome = await made.request();
  assert.deepEqual([outcome.status, outcome.status === 'failed' && outcome.error.code], ['failed', 'unavailable']);
  assert.equal(everythingKept(made, [outcome]).includes(EMAIL), false);
});

test('the schema is held against what was mapped, before the masks', async () => {
  const made = await connected();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: [{ path: '/amount', strategy: 'redact' }], resultSchema: { type: 'object', additionalProperties: false, properties: { amount: { type: 'number' } } } });
  await made.installBinding({ ...LOOKUP_BINDING, resultMapping: [{ to: '/amount', from: '/total' }] } as ActionBinding);
  made.system.instead = () => reply(200, { total: 12, other: 'x' });
  const outcome = await made.request();
  assert.deepEqual(outcome.status === 'executed' && outcome.result, { amount: '[redacted]' });
});

test('a write whose answer is not what the action describes was carried out, and is not called a failure', async () => {
  const made = await connected();
  made.packs.actions.set(REFUND.id, { ...REFUND, resultSchema: { type: 'object', required: ['reference'] } });
  const asked = await made.request({ actionId: REFUND.id, args: { orderId: 'o-1', total: '5.00' } });
  const outcome = await made.confirm(tokenOf(asked));
  assert.deepEqual(outcome.status === 'executed' && outcome.result, { omitted: 'result_not_as_described' });
  assert.equal(made.system.refunds.length, 1);
});

test('an action with a schema nobody can check is refused before anything is fetched', async () => {
  const made = await connected();
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultSchema: { oneOf: [] } });
  const outcome = await made.request();
  assert.deepEqual([outcome.status === 'failed' && outcome.error.code, made.system.calls.length], ['binding_missing', 0]);
});
