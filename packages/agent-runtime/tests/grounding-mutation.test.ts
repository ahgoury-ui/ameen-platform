/**
 * A property of the grounding check: change one value of an honest answer in any of the ways below,
 * and the answer is no longer grounded. The changes are drawn with a small generator from a fixed
 * seed, so a failure can be repeated.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidence, type Evidence } from '../src/grounding/evidence.js';
import { verifyGrounding } from '../src/grounding/verifier.js';

const SEED = 0x5eed1234;
const MUTANTS = 600;

function evidence(): Evidence {
  const held = createEvidence();
  held.add({ id: 'ab-1001', state: 'shipped', total: 250.5, currency: 'AED', expected: '2026-12-28', courier: 'Demo Post', balance: 18250.4, limit: 3000000, opens: '09:45', pieces: 14 });
  // A passage the turn cites. Nothing the customer wrote and no title of a pack is evidence.
  held.addText('الرصيد والإجمالي بالدرهم');
  return held;
}

/** Every true number of the evidence, as a figure: a change that lands on one of them is no invention. */
const TRUE_NUMBERS = new Set([250.5, 18250.4, 3000000, 14, 2026, 0.14, 2.505, 182.504, 30000, 20.26]);

/** mulberry32. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
const next = generator(SEED);
const below = (limit: number): number => Math.floor(next() * limit);
const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;

type Kind = 'number' | 'id' | 'date' | 'time' | 'name' | 'unit';
/** An honest answer in three parts: what stands before the value, the value, what stands after it. */
const HONEST: readonly (readonly [string, string, string, Kind])[] = [
  ['The total is ', '250.5', ' AED.', 'number'],
  ['Total: ', '250.5', '\nCurrency: AED', 'number'],
  ['The balance is ', '18250.4', ' AED.', 'number'],
  ['The limit is ', '3000000', ' AED.', 'number'],
  ['You have ', '14', ' pieces.', 'number'],
  ['الإجمالي ', '250.5', ' بالدرهم', 'number'],
  ['Order ', 'ab-1001', ' was shipped.', 'id'],
  ['Id: ', 'ab-1001', '\nState: shipped', 'id'],
  ['It is expected on ', '2026-12-28', '.', 'date'],
  ['It opens at ', '09:45', '.', 'time'],
  ['It was shipped with ', 'Demo', ' Post.', 'name'],
  ['The total is 250.5 ', 'AED', '.', 'unit'],
  ['You have 14 ', 'pieces', '.', 'unit'],
];

const SCRIPT_ZEROS = [0x0660, 0x06f0, 0x0966, 0x09e6, 0xff10];
const WORDS = ['one', 'seven', 'twelve', 'ninety nine', 'three hundred', 'two thousand', 'forty-two', 'خمسة', 'ألفان', 'سبعة وعشرون', 'مليونا'];
const NAMES = ['Falcon', 'Omar', 'Express', 'Nadia', 'Rapid', 'North'];
const UNITS = ['USD', 'EUR', 'dollars', 'dirhams', 'kg', 'days', 'boxes', 'euros', 'دينار', 'ريال'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const digitPlaces = (value: string): number[] => [...value].flatMap((char, at) => (/\d/.test(char) ? [at] : []));
const replaceAt = (value: string, at: number, by: string): string => value.slice(0, at) + by + value.slice(at + 1);
const otherDigit = (digit: string): string => String((Number(digit) + 1 + below(9)) % 10);
const two = (value: number): string => String(value).padStart(2, '0');

function changeDigit(value: string): string {
  const at = pick(digitPlaces(value));
  return replaceAt(value, at, otherDigit(value[at] as string));
}

function writeDate(year: number, month: number, day: number): string {
  return pick([`${year}-${two(month)}-${two(day)}`, `${day} ${MONTHS[month - 1]} ${year}`, `${two(day)}/${two(month)}/${year}`, `${MONTHS[month - 1]} ${day}, ${year}`]);
}

/** Each way of changing a value, with the kinds of value it changes. A change gives `undefined` where it does not apply. */
const CHANGES: Readonly<Record<string, readonly [readonly Kind[], (value: string) => string | undefined]>> = {
  'a digit is changed': [['number'], changeDigit],
  'a digit is added': [['number'], (value) => value + String(1 + below(9))],
  'a digit is dropped': [['number'], (value) => replaceAt(value, pick(digitPlaces(value)), '')],
  'the sign is turned': [['number'], (value) => pick(['-', '−', '–', '- ']) + value],
  'a magnitude is added': [['number'], (value) => value + pick(['k', 'K', 'M', 'm', 'mn', 'bn', 'B', ' million', ' thousand', ' billion', ' ألف', ' مليون'])],
  'the decimal point is moved': [['number'], (value) => (value.includes('.') ? value.replace('.', '').replace(/^(\d+)(\d{2})$/, pick(['$1$2', '$1.$2'])) : `${value.slice(0, -1)}.${value.slice(-1)}`)],
  'the digits are of another script, and one is changed': [['number'], (value) => {
    const zero = pick(SCRIPT_ZEROS);
    return changeDigit(value).replace(/\d/g, (digit) => String.fromCodePoint(zero + Number(digit)));
  }],
  'the number is another number in words': [['number'], () => pick(WORDS)],
  'the number is put in a percentage of another': [['number'], (value) => `${changeDigit(value)}%`],
  'a character of the identifier is changed': [['id'], (value) => {
    const at = below(value.length);
    const by = /\d/.test(value[at] as string) ? otherDigit(value[at] as string) : pick([...'cdxyz0_']);
    return replaceAt(value, at, by);
  }],
  'a character of the identifier is added or dropped': [['id'], (value) => pick([value + String(below(10)), `0${value}`, replaceAt(value, below(value.length), ''), value.replace('-', '')])],
  'the day of the date is moved': [['date'], () => writeDate(2026, 12, 1 + below(27))],
  'the month of the date is moved': [['date'], () => writeDate(2026, 1 + below(11), 28)],
  'the year of the date is moved': [['date'], () => writeDate(pick([2024, 2025, 2027, 2028, 2036]), 12, 28)],
  'the date is a day by its name': [['date'], () => pick(['Tuesday', 'Friday', 'tomorrow', 'today', 'Sunday', 'الثلاثاء', 'غدا'])],
  'the time is moved': [['time'], () => pick([`${two(below(9))}:45`, `09:${two(below(45))}`, '9:45 pm', '9:45 p.m.', '21:45', `${1 + below(8)}:45 am`, '9 am', '9:45 م'])],
  'the name is another name': [['name'], () => pick(NAMES)],
  'the unit is another unit': [['unit'], () => pick(UNITS)],
};

test('every honest answer of the property is grounded as it stands', () => {
  for (const [before, value, after] of HONEST) assert.deepEqual(verifyGrounding(before + value + after, evidence()).problems, [], before + value + after);
});

test('an honest answer with one value changed is never grounded', () => {
  const held = evidence();
  const made: Record<string, number> = {};
  const names = Object.keys(CHANGES);
  assert.ok(names.length >= 10);
  for (let count = 0; count < MUTANTS;) {
    const name = names[(count + below(names.length)) % names.length] as string;
    const [kinds, change] = CHANGES[name] as (typeof CHANGES)[string];
    const [before, value, after] = pick(HONEST.filter(([, , , kind]) => kinds.includes(kind)));
    const changed = change(value);
    // A change that gives the value back, or another true figure of the evidence, is no invention.
    if (changed === undefined || changed === value || TRUE_NUMBERS.has(Number(changed))) continue;
    const answer = before + changed + after;
    assert.equal(verifyGrounding(answer, held).grounded, false, `${name}: ${JSON.stringify(answer)} passed`);
    made[name] = (made[name] ?? 0) + 1;
    count += 1;
  }
  for (const name of names) assert.ok((made[name] ?? 0) >= 10, `${name}: only ${made[name] ?? 0} mutants`);
});
