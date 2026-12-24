/** What is found, what is not claimed to be found, and that no text can make the search slow. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectPersonalData } from '../src/index.js';
import { Anonymiser, StreamRestorer } from '../src/privacy/anonymise.js';
import { fitsSchema, assertSupportedSchema } from '../src/schema.js';

const found = (text: string): string[] => detectPersonalData(text).map((span) => `${span.kind}:${text.slice(span.start, span.end)}`);

test('found', () => {
  const cases: [text: string, ...expected: string[]][] = [
    ['write to a.b+c@mail.example.', 'EMAIL:a.b+c@mail.example'],
    ['link?u=a%40mail.example&x', 'EMAIL:a%40mail.example'],
    ['علي@مثال.إختبار', 'EMAIL:علي@مثال.إختبار'],
    ['call +971 50 123 4567 now', 'PHONE:971 50 123 4567'],
    ['call 050-123-4567', 'PHONE:050-123-4567'],
    ['رقمي ٠٥٠١٢٣٤٥٦٧', 'PHONE:٠٥٠١٢٣٤٥٦٧'],
    ['full-width ４１１１１１１１１１１１１１１１', 'CARD:４１１１１１１１１１１１１１１１'],
    ['card 4111-1111-1111-1111 ok', 'CARD:4111-1111-1111-1111'],
    ['4111\n1111\r\n1111\n1111', 'CARD:4111\n1111\r\n1111\n1111'],
    ['4111, 1111, 1111, 1111.', 'CARD:4111, 1111, 1111, 1111'],
    ['4111_1111_1111_1111', 'CARD:4111_1111_1111_1111'],
    ['4111    1111    1111    1111', 'CARD:4111    1111    1111    1111'],
    ['3782\n822463\n10005', 'CARD:3782\n822463\n10005'],
    ['call 050/123/4567 or 050·123·4567', 'PHONE:050/123/4567', 'PHONE:050·123·4567'],
    ['GB82 WEST 1234 5698 7654 32', 'ACCOUNT:GB82 WEST 1234 5698 7654 32'],
    ['784-1990-1234567-1', 'NUMBER:784-1990-1234567-1'],
    ['passport no. X12 3456', 'ID:X12 3456'],
    ['AB1234567', 'ID:AB1234567'],
    ['my account is 12345', 'ACCOUNT:12345'],
    ['born on 24 December 1990', 'DATE:24 December 1990'],
    ['PIN: 4821', 'SECRET:4821'],
  ];
  for (const [text, ...expected] of cases) assert.deepEqual(found(text), expected, text);
});

test('left as it is', () => {
  for (const text of ['on 2026-12-24 at 10:30', '24/12/2026 10:30', '2024, 2025, 2026, 2027', '4111, 1111, 1111, 1112', 'it costs 12,500.75', 'room 412 for 3 nights', '1234567.891234', 'in 2024 2025 2026', 'version 1.2.3', 'item@home', 'a card for you', '']) assert.deepEqual(found(text), [], text);
});

test('one value has one placeholder, whatever is around it, and different values have different ones', () => {
  const a = new Anonymiser();
  assert.equal(a.text('a@x.example, b@x.example, a@x.example'), '[ANON_EMAIL_1], [ANON_EMAIL_2], [ANON_EMAIL_1]');
  assert.deepEqual(a.json({ email: 'a@x.example', deep: [{ mail: 'b@x.example' }] }), { email: '[ANON_EMAIL_1]', deep: [{ mail: '[ANON_EMAIL_2]' }] });
});

test('a placeholder the customer typed is not taken for one of ours', () => {
  const a = new Anonymiser();
  const sent = a.text('a@x.example says [ANON_EMAIL_1]');
  assert.equal(sent, '[ANON_EMAIL_1] says [ANON_LITERAL_1]');
  assert.equal(a.restoreText(sent), 'a@x.example says [ANON_EMAIL_1]');
});

test('a placeholder is known again in the forms models write it in, and a value keeps its type', () => {
  const a = new Anonymiser();
  const sent = a.json({ phone: 971501234567, note: 'x@y.example' });
  assert.deepEqual(a.restoreJson(sent), { phone: 971501234567, note: 'x@y.example' });
  for (const form of ['[anon_email_1]', 'ANON_EMAIL_1', '[ANON\\_EMAIL\\_1]']) assert.equal(a.restoreText(`to ${form}.`), 'to x@y.example.');
  assert.throws(() => a.restoreJson({ to: '[ANON_EMAIL_2]' }));
});

test('nothing is held back by a stream longer than it could be a placeholder', () => {
  const r = new StreamRestorer(new Anonymiser());
  assert.equal(r.push('[ANONYMOUS] and '), '[ANONYMOUS] and ');
  assert.equal(r.push(`[ANON_${'X'.repeat(40)}`).length, 46);
  assert.equal(r.push('[AN'), '');
  assert.equal(r.end(), '[AN');
});

test('hostile texts take time in proportion to their length', { timeout: 120_000 }, () => {
  // Were any search quadratic, these would take many minutes; the limit is far from what they need.
  const size = 400_000;
  for (const piece of ['1', '1 ', 'a@', '@', '+1-', 'AA11', 'AA11 ', 'card ', 'born 1 ', '[ANON_', '(1)', 'رقم ', '1.', 'pin no no ']) {
    const text = piece.repeat(size / piece.length);
    const a = new Anonymiser();
    a.know('Some Person');
    a.restoreText(a.text(text));
  }
  // Placeholders without end, each uncovered by the replacement of the one before: refused, not sent half done.
  assert.throws(() => new Anonymiser().text('ANON_A_1'.repeat(50_000)), { details: { reason: 'anonymisation_unfinished' } });
});

test('schemas: what fits, what does not, and what is refused because it could not be checked', () => {
  const schema = { type: 'object', properties: { n: { type: 'integer', minimum: 1, exclusiveMaximum: 5 }, s: { type: 'string', maxLength: 2 }, l: { type: 'array', items: { enum: ['a', 1] }, maxItems: 2 }, o: { anyOf: [{ type: 'null' }, { const: { x: 1 } }] } }, required: ['n'], additionalProperties: false } as const;
  assertSupportedSchema(schema);
  for (const good of [{ n: 1 }, { n: 4, s: '😀😀', l: ['a', 1], o: null }, { n: 2, o: { x: 1 } }]) assert.equal(fitsSchema(schema, good), true, JSON.stringify(good));
  for (const bad of [{}, { n: 5 }, { n: 1.5 }, { n: '1' }, { n: 1, s: 'abc' }, { n: 1, l: ['b'] }, { n: 1, l: ['a', 'a', 'a'] }, { n: 1, o: { x: 2 } }, { n: 1, extra: 1 }, [], null, 'x']) assert.equal(fitsSchema(schema, bad), false, JSON.stringify(bad));
  for (const refused of [{ pattern: 'a' }, { $ref: '#' }, { properties: { a: { oneOf: [] } } }, { type: 'text' }]) assert.throws(() => assertSupportedSchema(refused));
});
