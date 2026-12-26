/** What a document of somebody else can cost: at the largest size there is, whichever way it names one part of itself again and again. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { MAX_DOCUMENT_CHARS, readOpenApi } from '../src/import/openapi.js';
import { readTools } from '../src/import/tools.js';

const MOST_MS = 1500;
const ref = (name: string): JsonObject => ({ $ref: `#/components/schemas/${name}` });
const many = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));
const properties = (count: number, of: JsonValue = {}): JsonObject => Object.fromEntries(many(count, (index) => [`p${index.toString(36)}`, of]));
const wide = (count: number, of: JsonValue = { type: 'string' }): JsonObject => ({ type: 'object', properties: properties(count, of), required: many(count, (index) => `p${index.toString(36)}`) });

/** Schemas called `S`, each making as much as it can of as little as it can. `size` is how large it may be written. */
const SCHEMAS: Readonly<Record<string, (size: number) => JsonObject>> = {
  'allOf of one large schema': (size) => ({ L: wide(size / 50), S: { allOf: many(size / 70, () => ref('L')) } }),
  'allOf of one schema as large as is merged': (size) => ({ L: wide(990), S: { allOf: many(99, () => ref('L')) }, T: { allOf: many(Math.min(size / 70, 99), () => ref('S')) } }),
  'allOf that doubles at each level': () => Object.fromEntries([['L', wide(900)], ...many(15, (level): [string, JsonValue] => [level === 14 ? 'S' : `M${level}`, { allOf: many(90, () => ref(level === 0 ? 'L' : `M${level - 1}`)) }])]),
  'allOf that is too deep every time': () => Object.fromEntries([...many(40, (level): [string, JsonValue] => [level === 0 ? 'S' : `M${level}`, { allOf: [wide(500), ref(level === 39 ? 'S' : `M${level + 1}`)] }])]),
  'oneOf of very many nothings': (size) => ({ S: { type: 'object', properties: properties(1000, ref('N')) }, N: { oneOf: [{ type: 'string' }, ...many(size / 20, () => ({ type: 'null' }))] } }),
  'anyOf around allOf around oneOf': (size) => ({ L: wide(900), A: { allOf: many(90, () => ref('L')) }, O: { oneOf: [ref('A'), { type: 'null' }] }, S: { type: 'object', properties: properties(1000, { anyOf: [ref('O'), { type: 'null' }] }) }, X: many(size / 10, () => ({})) }),
  'objects that hold themselves': (size) => ({ S: { type: 'object', properties: properties(Math.min(size / 60, 900), ref('S')) } }),
  'objects that hold nothing': (size) => ({ S: { type: 'object', properties: properties(size / 60, ref('S2')) }, S2: { type: 'object', properties: properties(900, { type: 'object' }) } }),
  'one value said at length by every field': () => ({ S: { type: 'object', properties: properties(1000, ref('V')) }, V: { type: 'string', description: '\u200b '.repeat(100_000), enum: many(100, (index) => `${index}`.padEnd(128, 'x')) } }),
  'references that lead on': (size) => ({ S: { type: 'object', properties: properties(size / 60, ref('R0')) }, ...Object.fromEntries(many(15, (index) => [`R${index}`, ref(`R${index + 1}`)])), R15: { type: 'string' } }),
  'a reference that is very long': (size) => ({ S: { type: 'object', properties: properties(900, { $ref: `#/${'x/'.repeat(Math.floor(size / 2000))}` }) } }),
  'names nobody can use': (size) => ({ S: { type: 'object', properties: Object.fromEntries(many(Math.min(size / 40, 900), (index) => [`\u200b${index}`.padEnd(1800, 'y'), {}])) } }),
};
type Use = (schemas: JsonObject) => JsonObject;
const operationsOf = (count: number, operation: JsonObject): JsonObject => ({ openapi: '3.0.0', info: { title: 't', version: '1' }, paths: Object.fromEntries(many(count, (index) => [`/x${index}`, { post: operation }])) });
const body: JsonObject = { requestBody: { content: { 'application/json': { schema: ref('S') } } } };
const answer: JsonObject = { responses: { 200: { content: { 'application/json': { schema: { type: 'array', items: ref('S') } } } } } };
/** The ways a document comes to look at one schema. */
const USES: Readonly<Record<string, Use>> = {
  'one operation': (schemas) => ({ ...operationsOf(1, { ...body, ...answer }), components: { schemas } }),
  'every operation': (schemas) => ({ ...operationsOf(300, { ...body, ...answer }), components: { schemas } }),
  'every parameter of every operation': (schemas) => ({ openapi: '3.0.0', paths: Object.fromEntries(many(300, (index) => [`/x${index}`, { $ref: '#/components/item' }])), components: { schemas, item: { post: { parameters: many(40, (index) => ({ name: `q${index}`, in: 'query', schema: ref('S') })) } } } }),
};

/**
 * What reading costs this thread, in milliseconds of a processor. The time on the clock would also
 * count whatever else the machine does meanwhile. A crowded processor can only make it look
 * dearer, never cheaper, so what is too much has to be too much each time.
 */
function timed(read: () => unknown): number {
  let least = Infinity;
  for (let attempt = 0; attempt < 5 && least >= MOST_MS; attempt += 1) least = Math.min(least, once(read));
  return least;
}

function once(read: () => unknown): number {
  const began = process.threadCpuUsage();
  try {
    read();
  } catch (error) {
    assert.match(String((error as { details?: { reason?: string } }).details?.reason), /^document_/);
  }
  const { user, system } = process.threadCpuUsage(began);
  return (user + system) / 1000;
}

const SIZE = 1_700_000;
for (const [name, schemas] of Object.entries(SCHEMAS)) {
  test(`${name} is read or refused in about a second`, () => {
    const made = schemas(SIZE);
    for (const [use, documentOf] of Object.entries(USES)) {
      const text = JSON.stringify(documentOf(made));
      assert.ok(text.length <= MAX_DOCUMENT_CHARS, `${use}: ${text.length}`);
      const ms = timed(() => readOpenApi(text));
      assert.ok(ms < MOST_MS, `${use}: ${Math.round(ms)} ms`);
    }
    const inTool = JSON.parse(JSON.stringify(made).replaceAll('#/components/schemas/', '#/$defs/')) as JsonObject;
    const definition: JsonObject = { inputSchema: { type: 'object', properties: properties(900, { $ref: '#/$defs/S' }), $defs: inTool }, outputSchema: { type: 'object', properties: { x: { $ref: '#/$defs/S' } }, $defs: inTool } };
    const ms = timed(() => readTools(many(100, (index) => ({ name: `t${index}`, digest: 'd', definition }))));
    assert.ok(ms < MOST_MS, `tools: ${Math.round(ms)} ms`);
  });
}

test('lists and media types that every operation shares are counted each time', () => {
  const parameters = many(60_000, () => ({ $ref: '#/x' }));
  const content = properties(100_000, 0);
  const documents: JsonObject[] = [
    { openapi: '3.0.0', paths: Object.fromEntries(many(300, (index) => [`/x${index}`, { $ref: '#/components/item' }])), components: { item: { parameters, get: {}, post: {}, put: {}, patch: {}, delete: {} } } },
    { ...operationsOf(300, { requestBody: { $ref: '#/components/body' } }), components: { body: { content } } },
    { openapi: '3.0.0', paths: properties(60_000, { $ref: '#/nowhere' }) },
  ];
  for (const [index, document] of documents.entries()) {
    const text = JSON.stringify(document);
    assert.ok(text.length < MAX_DOCUMENT_CHARS);
    const ms = timed(() => readOpenApi(text));
    assert.ok(ms < MOST_MS, `${index}: ${Math.round(ms)} ms`);
  }
});

test('an ordinary document with one schema that all operations share is read whole', () => {
  const schemas = { Base: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, S: { allOf: [ref('Base'), wide(30)] } };
  const { operations, skipped } = readOpenApi(JSON.stringify({ ...operationsOf(300, { ...body, ...answer }), components: { schemas } }));
  assert.deepEqual([operations.length, skipped.length, operations[299]?.inputs.length, operations[299]?.outputs.length], [300, 0, 31, 31]);
});

test('what is needed and was not looked at, because too much came before it, keeps the operation out', () => {
  const schema = { type: 'object', required: ['last'], properties: { ...properties(400, { type: 'object' }), last: { type: 'object' } } };
  const { operations, skipped } = readOpenApi(JSON.stringify(operationsOf(1, { requestBody: { content: { 'application/json': { schema } } } })));
  assert.deepEqual([operations.length, skipped], [0, [{ name: 'POST /x0', reason: 'body_unusable' }]]);
});
