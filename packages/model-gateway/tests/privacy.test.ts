/** What is found, what is not claimed to be found, and that no text can make the search slow. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectPersonalData } from '../src/index.js';
import { Anonymiser, knownValues } from '../src/privacy/anonymise.js';
import { FieldRules } from '../src/privacy/fields.js';
import { Placeholders, StreamRestorer } from '../src/privacy/placeholders.js';
import { fitsSchema, assertSupportedSchema } from '../src/schema.js';

/** Runs work that would pause, without pausing. */
function drained<T>(steps: Generator<number, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
const rules = new FieldRules();
const room = (): { left: number } => ({ left: 1000 });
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
    // One point and nothing else is a decimal, and only what stands before the point counts.
    ['123456789.50 and 4111111111111111.5', 'NUMBER:123456789.50', 'CARD:4111111111111111.5'],
    ['+971.501234567, 0501.234567, 612.345.678', 'PHONE:971.501234567', 'PHONE:0501.234567', 'NUMBER:612.345.678'],
    // All its digits are a card number, whatever sign or time is around them.
    ['41111111.11111111 and 4111111.111111111', 'CARD:41111111.11111111', 'CARD:4111111.111111111'],
    ['411.111 111.111 111.1', 'CARD:411.111 111.111 111.1'],
    ['7 x 411.111 111.111 111.1', 'CARD:411.111 111.111 111.1'],
    ['5.5 41111111.11111111 2.5', 'CARD:41111111.11111111'],
    ['00:00:00.4111111111111111', 'CARD:00.4111111111111111'],
    ['10:20:30.4111111111111111', 'CARD:4111111111111111'],
    ['4111 x 1111 x 1111 x 1111', 'CARD:4111 x 1111 x 1111 x 1111'],
    ['41111111 - 11111111, 411111+1111111111, 41111111=11111111', 'CARD:41111111 - 11111111', 'CARD:411111+1111111111', 'CARD:41111111=11111111'],
    // A spaced dash joins what begins as a phone number does, or stands after a word for one.
    ['0501 - 234567', 'PHONE:0501 - 234567'],
    ['+971 - 50 - 1234567', 'PHONE:971 - 50 - 1234567'],
    ['ssn 123 - 45 - 6789', 'ID:123 - 45 - 6789'],
    ['mobile: 612 - 345 - 678', 'PHONE:612 - 345 - 678'],
    ['account 1234 - 5678', 'ACCOUNT:1234 - 5678'],
    // Lists of short groups cannot be told from a phone number.
    ['sizes 38 40 42 44 46', 'NUMBER:38 40 42 44 46'],
    ['rooms 101 102 103', 'NUMBER:101 102 103'],
    ['open 0900-1700 1000-1600', 'PHONE:0900-1700 1000-1600'],
    ['1 250 000 000.00', 'NUMBER:1 250 000 000.00'],
    // Whatever the size of the groups, nine digits are a number that can identify someone.
    ['reach me on 612 345 678 after six', 'NUMBER:612 345 678'],
    ['971 501 234 567', 'NUMBER:971 501 234 567'],
    ['33 6 12 34 56 78', 'NUMBER:33 6 12 34 56 78'],
    ['id 784 199 012 345 671', 'NUMBER:784 199 012 345 671'],
    ['tax 123 456 789', 'NUMBER:123 456 789'],
    ['612-345-678, 612.345.678, 612/345/678', 'NUMBER:612-345-678', 'NUMBER:612.345.678', 'NUMBER:612/345/678'],
    ['1 000 000 000', 'NUMBER:1 000 000 000'],
    ['order 2026-12-24-000123', 'NUMBER:2026-12-24-000123'],
    // Digits of other scripts and shapes, escapes, and line ends inside an account number.
    ['०५०१२३४५६७', 'PHONE:०५०१२३४५६७'],
    ['০৫০১২৩৪৫৬৭', 'PHONE:০৫০১২৩৪৫৬৭'],
    ['𝟎𝟓𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕!', 'PHONE:𝟎𝟓𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕'],
    ['①②③④⑤⑥⑦⑧⑨⑩.', 'NUMBER:①②③④⑤⑥⑦⑧⑨⑩'],
    ['4111%201111%201111%201111', 'CARD:4111%201111%201111%201111'],
    ['john.doe\\u0040mail.example', 'EMAIL:john.doe\\u0040mail.example'],
    ['john.doe&#64;mail.example', 'EMAIL:john.doe&#64;mail.example'],
    ['5%612345678', 'NUMBER:612345678'],
    ['GB82 WEST 1234\n5698 7654 32', 'ACCOUNT:GB82 WEST 1234\n5698 7654 32'],
    ['PIN: 4821', 'SECRET:4821'],
  ];
  for (const [text, ...expected] of cases) assert.deepEqual(found(text), expected, text);
});

test('left as it is', () => {
  for (const text of ['on 2026-12-24 at 10:30', '24/12/2026 10:30', '2024, 2025, 2026, 2027', '4111, 1111, 1111, 1112', 'it costs 12,500.75', 'room 412 for 3 nights', '12345678.90', '3.14159', '1234567.891234', '0.123456789', '0.30000000000000004', '250000.500', 'prices 12.50 13.75 9.99', '1 250 000.00', '100 + 200 + 300', 'between 50000 - 100000', '100 - 200 - 300', '2026-12-24 - 2026-12-31', '41111111.11111112', '0.5 - 0.75', '10:20:30.1234567',  '300 x 400 x 500 = 60000000', '2026-12-24T08:00:00.0000000Z', '2026-12-24T08:00:00.123456789-05:00', 'lat 25.2048493, lon 55.2707828', 'in 2024 2025 2026', 'version 1.2.3', 'item@home', 'a card for you', '']) assert.deepEqual(found(text), [], text);
});

test('one value has one placeholder, whatever is around it, and different values have different ones', () => {
  const a = new Anonymiser();
  assert.equal(a.text('a@x.example, b@x.example, a@x.example'), '[ANON_EMAIL_1], [ANON_EMAIL_2], [ANON_EMAIL_1]');
  assert.deepEqual(drained(a.json({ email: 'a@x.example', deep: [{ mail: 'b@x.example' }] }, rules)), { email: '[ANON_EMAIL_1]', deep: [{ mail: '[ANON_EMAIL_2]' }] });
});

test('a placeholder the customer typed is not taken for one of ours', () => {
  const a = new Anonymiser();
  const sent = a.text('a@x.example says [ANON_EMAIL_1]');
  assert.equal(sent, '[ANON_EMAIL_1] says [ANON_LITERAL_1]');
  assert.equal(a.placeholders.restoreText(sent, 1000)[0], 'a@x.example says [ANON_EMAIL_1]');
});

test('a placeholder is known again in the forms models write it in, and a value keeps its type', () => {
  const a = new Anonymiser();
  const sent = drained(a.json({ phone: 971501234567, note: 'x@y.example' }, rules));
  assert.deepEqual(a.placeholders.restoreJson(sent, room()), { phone: 971501234567, note: 'x@y.example' });
  for (const form of ['[anon_email_1]', 'ANON_EMAIL_1', '[ANON\\_EMAIL\\_1]']) assert.equal(a.placeholders.restoreText(`to ${form}.`, 1000)[0], 'to x@y.example.');
  assert.throws(() => a.placeholders.restoreJson({ to: '[ANON_EMAIL_2]' }, room()));
});

test('nothing is held back by a stream longer than it could be a placeholder', () => {
  const r = new StreamRestorer(new Placeholders());
  assert.equal(r.push('[ANONYMOUS] and ', 1000)[0], '[ANONYMOUS] and ');
  assert.equal(r.push(`[ANON_${'X'.repeat(40)}`, 1000)[0].length, 46);
  assert.equal(r.push('[AN', 1000)[0], '');
  assert.equal(r.end(1000)[0], '[AN');
});

test('hostile texts take time in proportion to their length', { timeout: 120_000 }, () => {
  // Were any search quadratic, these would take many minutes; the limit is far from what they need.
  const size = 400_000;
  for (const piece of ['1', '1 ', 'a@', '@', '+1-', 'AA11', 'AA11 ', 'card ', 'born 1 ', '[ANON_', '(1)', 'رقم ', '1.', 'pin no no ', '%40', 'x%40', 'a%40b.c ', '1\n', 'GB82', '２', '\\u0040']) {
    const text = piece.repeat(size / piece.length);
    const a = new Anonymiser(knownValues(['Some Person']));
    a.placeholders.restoreText(a.text(text), Infinity);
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
