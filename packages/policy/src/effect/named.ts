/**
 * Rules that name a person, a session or an address, made to fit what was kept: digests. Whether two
 * of them are equal can be told by the digests; what is inside of one cannot.
 */
import type { JsonPrimitive } from '@ameen/kernel';
import type { Comparison, Condition, RuleSet } from '../rules/types.js';
import { INSIDE } from './past.js';

const NAMED: readonly string[] = ['customer.id', 'actor.id', 'actor.onBehalfOf.id', 'channel.address', 'session.id'];
const EQUALITY: readonly string[] = ['eq', 'neq', 'in', 'not_in'];

/** How a value of a field is named in what was kept. */
export type FieldName = (field: string, value: string) => Promise<string>;

/** The same conditions over digests. `name` is asked once for each value. */
export async function namedConditions(content: RuleSet, name: FieldName): Promise<readonly Condition[]> {
  const known = new Map<string, Promise<string>>();
  const named = (field: string, value: JsonPrimitive): Promise<JsonPrimitive> | JsonPrimitive => {
    if (typeof value !== 'string') return value;
    const key = `${field}\u0000${value}`;
    const found = known.get(key) ?? name(field, value);
    known.set(key, found);
    return found;
  };
  const compared = async (one: Comparison): Promise<Comparison> => {
    if (!NAMED.includes(one.field) || one.op === 'exists') return one;
    if (!EQUALITY.includes(one.op)) return { ...one, field: `${INSIDE}${one.field}` };
    return { ...one, value: Array.isArray(one.value) ? await Promise.all((one.value as readonly JsonPrimitive[]).map((value) => named(one.field, value))) : await named(one.field, one.value as JsonPrimitive) };
  };
  const walk = async (condition: Condition): Promise<Condition> => {
    if ('all' in condition) return { all: await Promise.all(condition.all.map(walk)) };
    if ('any' in condition) return { any: await Promise.all(condition.any.map(walk)) };
    return 'not' in condition ? { not: await walk(condition.not) } : compared(condition);
  };
  return Promise.all(content.rules.map(({ when }) => walk(when)));
}

/** The fields a condition reads. */
export function fieldsOf(condition: Condition): string[] {
  if ('all' in condition) return condition.all.flatMap(fieldsOf);
  if ('any' in condition) return condition.any.flatMap(fieldsOf);
  return 'not' in condition ? fieldsOf(condition.not) : [condition.field];
}
