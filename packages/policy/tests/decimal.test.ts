import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDecimal, compareDecimal, formatDecimal, parseDecimal, type Decimal } from '../src/index.js';

const d = (text: string | number): Decimal => {
  const parsed = parseDecimal(text);
  assert.ok(parsed, `${text} should parse`);
  return parsed;
};

test('decimals compare exactly where floating point does not', () => {
  assert.equal(0.1 + 0.2 === 0.3, false, 'the trap this module avoids');
  assert.equal(compareDecimal(addDecimal(d('0.1'), d('0.2')), d('0.3')), 0);
  assert.equal(compareDecimal(d('100.00'), d('100')), 0);
  assert.equal(compareDecimal(d('100.01'), d('100')), 1);
  assert.equal(compareDecimal(d('99.999999999999'), d('100')), -1);
  assert.equal(compareDecimal(d('-1'), d('0.5')), -1);
  assert.equal(compareDecimal(d('900719925474099300000.01'), d('900719925474099300000.02')), -1, 'beyond the safe integers');
  assert.equal(formatDecimal(addDecimal(d('900719925474099300000.01'), d('0.99'))), '900719925474099300001.00');
});

test('a decimal is read from text or from a number the runtime prints plainly, and from nothing else', () => {
  for (const good of ['0', '12', '12.5', '-3.250', '0.000000000001', 7, 12.5, -3]) assert.ok(parseDecimal(good), String(good));
  const bad: unknown[] = ['', ' 1', '1 ', '+1', '01', '1.', '.5', '1e3', '1,000', '0x10', 'NaN', 'Infinity', '1.0000000000001', '1'.repeat(31), 1e21, 0.1 + 0.2, Number.NaN, Infinity, 2 ** 53 + 2, null, undefined, true, {}, [1], 10n];
  for (const value of bad) assert.equal(parseDecimal(value), undefined, String(value));
});

test('a decimal prints as it reads', () => {
  for (const text of ['0', '12.50', '-3.250', '0.05', '-0.05', '1000000000000000000000.000000000001']) assert.equal(formatDecimal(d(text)), text);
});
