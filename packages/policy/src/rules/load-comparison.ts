/** Validation of one comparison: the field exists, the operator exists, and the value fits both. */
import { parseDecimal, compareDecimal } from '../decimal.js';
import { ORDERED_VALUES, fieldKind, isTimeField, type FieldKind } from './fields.js';
import { OPERATORS, type Operator } from './types.js';

export interface Check {
  nodes: number;
  /** The values in the lists of the comparisons seen so far. */
  work: number;
  usesTime: boolean;
  issue(path: string, message: string): void;
}

export const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIST = 256;
const MAX_TEXT = 1024;

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_TEXT && value.isWellFormed();

/** Why a value cannot be compared for equality with a field of this kind; `undefined` when it can. */
function scalarProblem(kind: FieldKind, value: unknown): string | undefined {
  const ordered = ORDERED_VALUES[kind];
  if (ordered) return ordered.includes(value as string) ? undefined : `must be one of ${ordered.join(', ')}`;
  switch (kind) {
    case 'text':
      return isText(value) ? undefined : 'must be a text';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false';
    case 'number':
      return Number.isSafeInteger(value) ? undefined : 'must be a whole number';
    case 'decimal':
      return parseDecimal(value) ? undefined : 'must be an exact decimal, such as "100.00"';
    case 'date':
      return typeof value === 'string' && DATE_PATTERN.test(value) ? undefined : 'must be a date, such as "2026-12-24"';
    case 'clock':
      return 'is compared with time_between only';
    default:
      return isText(value) || typeof value === 'boolean' || parseDecimal(value) ? undefined : 'must be a text, true, false or an exact decimal';
  }
}

/** Why a value cannot be an upper or lower bound for a field of this kind. */
function orderedProblem(kind: FieldKind, value: unknown): string | undefined {
  if (kind === 'text' || kind === 'boolean' || kind === 'clock') return 'this field has no order';
  if (kind === 'dynamic') return parseDecimal(value) ? undefined : 'must be an exact decimal, such as "100.00"';
  return scalarProblem(kind, value);
}

/** -1, 0 or 1 for two bounds that already passed `orderedProblem`. */
function compareBounds(kind: FieldKind, low: unknown, high: unknown): number {
  const ordered = ORDERED_VALUES[kind];
  if (ordered) return Math.sign(ordered.indexOf(low as string) - ordered.indexOf(high as string));
  if (kind === 'date') return (low as string) < (high as string) ? -1 : low === high ? 0 : 1;
  const [a, b] = [parseDecimal(low), parseDecimal(high)];
  return a && b ? compareDecimal(a, b) : 0;
}

function checkList(kind: FieldKind, value: unknown, path: string, check: Check): void {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIST) return check.issue(path, `must list 1 to ${MAX_LIST} values`);
  check.work += value.length;
  value.forEach((item, index) => {
    const problem = scalarProblem(kind, item);
    if (problem) check.issue(`${path}[${index}]`, problem);
  });
}

function checkBetween(kind: FieldKind, value: unknown, path: string, check: Check): void {
  if (!Array.isArray(value) || value.length !== 2) return check.issue(path, 'must be a pair: the lowest and the highest value');
  const problems = value.map((bound) => orderedProblem(kind, bound));
  problems.forEach((problem, index) => problem && check.issue(`${path}[${index}]`, problem));
  if (problems.every((problem) => problem === undefined) && compareBounds(kind, value[0], value[1]) > 0) check.issue(path, 'the lowest value is above the highest');
}

function checkValue(field: string, kind: FieldKind, op: Operator, value: unknown, path: string, check: Check): void {
  const single = (problem: string | undefined): void => void (problem && check.issue(path, problem));
  switch (op) {
    case 'exists':
      return single(typeof value === 'boolean' ? undefined : 'must be true or false');
    case 'eq':
    case 'neq':
      return single(scalarProblem(kind, value));
    case 'in':
    case 'not_in':
      return checkList(kind, value, path, check);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return single(orderedProblem(kind, value));
    case 'between':
      return checkBetween(kind, value, path, check);
    case 'starts_with':
    case 'ends_with':
    case 'contains':
      if (kind !== 'text' && kind !== 'dynamic') return single('this operator needs a text field');
      if (op === 'contains' && kind === 'dynamic') return single(scalarProblem(kind, value));
      return single(isText(value) && value.length > 0 ? undefined : 'must be a text that is not empty');
    case 'time_between':
      if (field !== 'time.clock') return single('time_between compares the field time.clock only');
      if (!Array.isArray(value) || value.length !== 2 || value.some((clock) => typeof clock !== 'string' || !CLOCK_PATTERN.test(clock)) || value[0] === value[1]) {
        return single('must be two different times of day, such as ["22:00", "06:00"]');
      }
  }
}

export function checkComparison(value: Record<string, unknown>, path: string, check: Check): void {
  const { field, op } = value;
  const kind = typeof field === 'string' ? fieldKind(field) : undefined;
  if (kind === undefined) check.issue(`${path}.field`, 'unknown field');
  const known = OPERATORS.includes(op as Operator);
  if (!known) check.issue(`${path}.op`, `unknown operator; the operators are ${OPERATORS.join(', ')}`);
  if (kind === undefined || !known) return;
  if (isTimeField(field as string)) check.usesTime = true;
  if (!Object.hasOwn(value, 'value')) return check.issue(`${path}.value`, 'is required');
  checkValue(field as string, kind, op as Operator, value['value'], `${path}.value`, check);
}
