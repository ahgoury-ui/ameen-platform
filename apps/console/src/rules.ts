/**
 * A rule set as the editor holds it: the JSON itself, changed member by member, so that nothing in
 * it that has no field here is ever lost. What fits together the server says, for every request
 * again; the words below are only what can be chosen from, and a test holds them against the server's.
 */
import { at, type Json, type Row } from './definition.js';

export type FieldKind = 'text' | 'boolean' | 'number' | 'decimal' | 'date' | 'clock' | 'auth_level' | 'risk_tier' | 'autonomy' | 'dynamic';
/** The fields a rule may read, but for those of an action, which have the names the action gives them. */
export const FIELDS: Readonly<Record<string, FieldKind>> = {
  'action.id': 'text', 'action.access': 'text', 'action.riskTier': 'risk_tier', 'action.dataClassification': 'text', 'action.idempotent': 'boolean', 'action.version': 'text',
  'amount.value': 'decimal', 'amount.currency': 'text', 'customer.authLevel': 'auth_level', 'customer.id': 'text', 'channel.kind': 'text', 'channel.address': 'text',
  'actor.kind': 'text', 'actor.id': 'text', 'actor.onBehalfOf.kind': 'text', 'actor.onBehalfOf.id': 'text', 'strategy.level': 'autonomy', 'session.id': 'text',
  'time.clock': 'clock', 'time.dayOfWeek': 'number', 'time.date': 'date', 'time.hour': 'number', 'time.minute': 'number',
};
export const kindOf = (field: string): FieldKind => (Object.hasOwn(FIELDS, field) ? (FIELDS[field] as FieldKind) : 'dynamic');

export const VALUES: Readonly<Partial<Record<FieldKind, readonly string[]>>> = { auth_level: ['anonymous', 'identified', 'authenticated', 'step_up'], risk_tier: ['low', 'medium', 'high', 'critical'], autonomy: ['L0', 'L1', 'L2', 'L3', 'L4'] };
export const EFFECTS = ['allow', 'confirm', 'step_up', 'escalate', 'deny'] as const;
export const OPERATORS = ['eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'between', 'starts_with', 'ends_with', 'contains', 'time_between', 'exists'] as const;
export type Operator = (typeof OPERATORS)[number];

const SAME = ['eq', 'neq', 'in', 'not_in'] as const;
const ORDER = ['gt', 'gte', 'lt', 'lte', 'between'] as const;
const PART = ['starts_with', 'ends_with', 'contains'] as const;
/** What a field of this kind can be asked. */
export function operatorsOf(kind: FieldKind): readonly Operator[] {
  if (kind === 'clock') return ['time_between', 'exists'];
  if (kind === 'boolean') return [...SAME, 'exists'];
  if (kind === 'text') return [...SAME, ...PART, 'exists'];
  return [...SAME, ...ORDER, ...(kind === 'dynamic' ? PART : []), 'exists'];
}
const LISTS: readonly string[] = ['in', 'not_in', 'between', 'time_between'];
export const takesList = (op: string): boolean => LISTS.includes(op);

export const isRow = (value: Json | undefined): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
export const listOf = (value: Json | undefined): readonly Json[] => (Array.isArray(value) ? (value as readonly Json[]) : []);

/** A whole number as one, and anything else as it was typed, for the server to say what is wrong with it. */
export const numberOf = (typed: string): Json => (/^-?\d{1,15}$/.test(typed.trim()) ? Number(typed) : typed);

function scalarOf(kind: FieldKind, typed: string): Json {
  if (kind === 'number') return numberOf(typed);
  return (kind === 'boolean' || kind === 'dynamic') && (typed === 'true' || typed === 'false') ? typed === 'true' : typed;
}
/** The lines of a text as values. What reads as a value that was there before is that value, an empty text too; any other blank line is only how somebody types. */
export function listed(typed: string, before: Json | undefined, valueOfLine: (line: string) => Json): readonly Json[] {
  if (typed === typedOf(listOf(before))) return listOf(before);
  const [left, lines, values] = [[...listOf(before)], typed.split('\n'), [] as Json[]];
  const linesOf = (one: Json): readonly string[] => typedOf(one).split('\n');
  while (lines.length > 0) {
    // A value that was there may hold a line break of its own. Of several that begin here it is the longest: the first line of one may be another.
    const [known] = left.filter((one) => linesOf(one).every((line, place) => lines[place] === line)).sort((one, other) => linesOf(other).length - linesOf(one).length);
    if (known !== undefined) left.splice(left.indexOf(known), 1);
    const line = lines.splice(0, known === undefined ? 1 : linesOf(known).length)[0] as string;
    if (known !== undefined) values.push(known);
    else if (line.trim() !== '') values.push(valueOfLine(line));
  }
  return values;
}
/** What was typed for a condition, one value on each line where it takes several. Nothing for a field that is empty: the server then says that it is missing. */
export function valueOf(field: string, op: string, typed: string, before?: Json): Json | undefined {
  if (takesList(op)) return listed(typed, before, (line) => scalarOf(kindOf(field), line));
  if (op === 'exists') return typed === 'true';
  if (before !== undefined && !Array.isArray(before) && typedOf(before) === typed) return before;
  return typed === '' ? undefined : scalarOf(kindOf(field), typed);
}
export const typedOf = (value: Json | undefined): string => (value === undefined || value === null ? '' : Array.isArray(value) ? value.map(typedOf).join('\n') : typeof value === 'object' ? JSON.stringify(value) : String(value));

/** The condition with another field or operator, and a value only as far as it still fits. */
export function asked(condition: Row, change: { readonly field?: string; readonly op?: string }): Row {
  const [field, before] = [change.field ?? String(condition['field'] ?? ''), String(condition['op'] ?? '')];
  const wanted = change.op ?? before;
  const op = (operatorsOf(kindOf(field)) as readonly string[]).includes(wanted) ? wanted : (operatorsOf(kindOf(field))[0] as string);
  const fits = kindOf(field) === kindOf(String(condition['field'] ?? '')) && takesList(op) === takesList(before) && (op === 'exists') === (before === 'exists');
  const [first] = VALUES[kindOf(field)] ?? [];
  const value = fits ? condition['value'] : op === 'exists' ? true : takesList(op) ? [] : kindOf(field) === 'boolean' ? true : first;
  return { field, op, ...(value === undefined ? {} : { value }) };
}

export const NEW_CONDITION: Row = { field: 'action.id', op: 'eq' };
export const NEW_RULE: Row = { id: '', when: NEW_CONDITION, effect: 'deny' };
export const NEW_LIMIT: Row = { id: '', kind: 'velocity', actions: [], per: 'customer', windowSeconds: 86_400, maxCount: 5, effect: 'escalate' };

export type Shape = 'all' | 'any' | 'not' | 'one';
export const shapeOf = (condition: Json | undefined): Shape => (isRow(condition) ? ((['all', 'any', 'not'] as const).find((name) => Object.hasOwn(condition, name)) ?? 'one') : 'one');
/** The conditions in one: those of a group, or the one that is denied. */
export function partsOf(condition: Row): readonly Json[] {
  const shape = shapeOf(condition);
  return shape === 'one' ? [condition] : shape === 'not' ? [condition['not'] as Json] : listOf(condition[shape]);
}
/** The same conditions, put together in another way. Nothing that was written is dropped. */
export function reshaped(condition: Row, shape: Shape): Row {
  if (shapeOf(condition) === shape) return condition;
  const parts = partsOf(condition);
  const [only] = parts;
  const whole = shapeOf(condition) !== 'not' && parts.length === 1 && isRow(only) ? only : condition;
  if (shape === 'not') return { not: whole };
  if (shape === 'one') return isRow(only) ? only : NEW_CONDITION;
  return { [shape]: shapeOf(condition) === 'not' ? [condition] : parts };
}

/** Without the members that say nothing. A text that was emptied is not there. */
export const without = (row: Row, change: Readonly<Record<string, Json | undefined>>): Row => Object.fromEntries(Object.entries({ ...row, ...change }).filter(([name, value]) => value !== undefined && !(value === '' && Object.hasOwn(change, name)))) as Row;

const OF_EFFECT: Readonly<Record<string, string>> = { confirm: 'confirmation', step_up: 'requiredAuthLevel', escalate: 'queue' };
/** Another effect: what belonged to the one before goes with it. */
export const withEffect = (rule: Row, effect: string): Row => without(rule, { ...Object.fromEntries(Object.entries(OF_EFFECT).filter(([one]) => one !== effect).map(([, member]) => [member, undefined])), effect });
/** Another kind of limit, with the members that kind has. What it does when it is passed stays, also where it does not say so and refuses. */
export function withKind(limit: Row, kind: string): Row {
  if (kind === 'ceiling') return without(limit, { kind, max: limit['max'] ?? '0', per: undefined, windowSeconds: undefined, maxCount: undefined, maxTotal: undefined });
  const { effect: _effect, ...fresh } = NEW_LIMIT;
  return { ...fresh, ...without(limit, { kind, max: undefined }) };
}

export function moved<T>(items: readonly T[], from: number, by: -1 | 1): readonly T[] {
  const to = from + by;
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to] as T, next[from] as T];
  return next;
}

export interface Issue {
  readonly path: string;
  readonly message: string;
}
export const issuesOf = (answer: Json): readonly Issue[] => listOf(at(answer, 'issues')).map((issue) => ({ path: String(at(issue, 'path') ?? ''), message: String(at(issue, 'message') ?? '') }));
/** Those of one row, each with the way from the row to it. */
export const issuesAt = (issues: readonly Issue[], place: string): readonly Issue[] => issues.filter(({ path }) => path === place || path.startsWith(`${place}.`)).map(({ path, message }) => ({ path: path.slice(place.length + 1), message }));
/** Those of no row. */
export const issuesElsewhere = (issues: readonly Issue[]): readonly Issue[] => issues.filter(({ path }) => !/^\$\.(?:rules|limits)\[/.test(path));

/** A condition in one line, as it stands in the rule set. */
export function lineOf(condition: Json | undefined): string {
  if (!isRow(condition)) return '';
  const shape = shapeOf(condition);
  if (shape === 'one') return `${typedOf(condition['field'])} ${typedOf(condition['op'])} ${JSON.stringify(condition['value'] ?? '')}`;
  return `${shape}(${partsOf(condition).map(lineOf).join('; ')})`;
}
