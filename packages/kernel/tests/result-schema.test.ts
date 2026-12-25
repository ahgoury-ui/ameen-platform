/** The part of JSON Schema an action describes its result with: what it means, and that nothing else is taken. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitsResultSchema, resultSchemaProblem, type JsonObject, type JsonValue } from '@ameen/kernel';

const ORDER: JsonObject = {
  type: 'object', required: ['id', 'lines'], additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 8 }, state: { enum: ['open', 'paid'] }, total: { type: ['number', 'null'], minimum: 0, maximum: 100 },
    lines: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } }, kind: { const: 'order' },
  },
};
const good: JsonObject = { id: 'o-1', state: 'paid', total: 5.5, lines: [{ n: 1, more: true }], kind: 'order' };

test('a value fits when every part is what the schema says', () => {
  assert.equal(resultSchemaProblem(ORDER), undefined);
  assert.equal(fitsResultSchema(ORDER, good), true);
  assert.equal(fitsResultSchema(ORDER, { id: 'o-1', lines: [{ n: 1 }], total: null }), true, 'what is not required may be missing');
  const wrong: Record<string, JsonValue> = {
    'not an object': [], 'null': null, 'a missing member': { id: 'o-1' }, 'one member too many': { ...good, email: 'x' }, 'another type': { ...good, id: 7 }, 'too short': { ...good, id: '' }, 'too long': { ...good, id: '123456789' },
    'a value not listed': { ...good, state: 'lost' }, 'below': { ...good, total: -1 }, 'above': { ...good, total: 101 }, 'no items': { ...good, lines: [] }, 'too many items': { ...good, lines: [{ n: 1 }, { n: 1 }, { n: 1 }] },
    'an item of another shape': { ...good, lines: [{ n: 1.5 }] }, 'another constant': { ...good, kind: 'refund' },
  };
  for (const [what, value] of Object.entries(wrong)) assert.equal(fitsResultSchema(ORDER, value), false, what);
  assert.equal(fitsResultSchema({}, 'anything'), true);
});

test('a schema that says something nobody checks is not taken', () => {
  let deep: JsonObject = {};
  for (let level = 0; level < 20; level += 1) deep = { items: deep };
  const cases: readonly unknown[] = [
    'string', [], { $ref: '#/x' }, { pattern: '(a+)+$' }, { oneOf: [{}] }, { format: 'email' }, { type: 'text' }, { type: [] }, { required: 'id' }, { required: [1] }, { additionalProperties: {} }, { enum: [] }, { minimum: '1' },
    { maxItems: -1 }, { properties: [] }, { properties: { a: { nope: 1 } } }, { items: [{}] }, JSON.parse('{"properties":{"__proto__":{}}}'), { properties: { constructor: {} } }, deep,
    { properties: Object.fromEntries(Array.from({ length: 1001 }, (_unused, index) => [`p${index}`, {}])) },
  ];
  for (const schema of cases) assert.equal(typeof resultSchemaProblem(schema), 'string', JSON.stringify(schema).slice(0, 80));
  // A property of the value that is only inherited is not there.
  assert.equal(fitsResultSchema({ required: ['toString'] }, {}), false);
});
