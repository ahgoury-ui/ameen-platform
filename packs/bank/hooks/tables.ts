/** The tables of this pack (`data/*.json`) as the hooks use them. A table that is not usable stops the pack from loading. */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { patternProblem } from '@ameen/packs';

export type Tables = Readonly<Record<string, JsonValue>>;
export type Text = Readonly<Record<string, string>>;

/** At most this much of what a customer wrote is matched against a pattern. */
const MAX_QUESTION = 500;

export function check(holds: boolean, what: string): asserts holds {
  if (!holds) throw new Error(what);
}

/** A member of an object by a name that is only known when it runs. Read from the entries: the boundary check refuses `value[name]` in a hook. */
export const member = <T>(from: Readonly<Record<string, T>>, name: string): T | undefined => Object.entries(from).find(([key]) => key === name)?.[1];

export function table(tables: Tables, name: string): JsonObject {
  const value = member(tables, name);
  check(typeof value === 'object' && value !== null && !Array.isArray(value), `data/${name}.json is not there`);
  return value as JsonObject;
}

export function rows<T>(value: JsonValue | undefined, what: string): readonly T[] {
  check(Array.isArray(value) && value.length > 0, `${what} holds nothing`);
  return value as unknown as readonly T[];
}

export function positive(value: unknown, what: string): number {
  check(typeof value === 'number' && Number.isFinite(value) && value > 0, `${what} is not a positive number`);
  return value;
}

/** Whether one of the patterns is found. Patterns keep to the limits of the pack format, so the time this takes stays small. */
export function matcher(patterns: readonly string[], what: string): (text: string) => boolean {
  check(Array.isArray(patterns) && patterns.length > 0, `${what} has no patterns`);
  const compiled = patterns.map((source) => {
    const problem = patternProblem(source);
    check(problem === undefined, `${what}: a pattern ${problem}`);
    return new RegExp(source, 'iu');
  });
  return (text) => compiled.some((pattern) => pattern.test(text.slice(0, MAX_QUESTION)));
}

/** An argument as a number. The gateway has checked its type: an amount is a number or its decimal text. */
export function numberOf(args: JsonObject, name: string): number | undefined {
  const value = member(args, name);
  if (value === undefined || value === null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export const textOf = (args: JsonObject, name: string): string => {
  const value = member(args, name);
  return typeof value === 'string' ? value : '';
};

/** `a, b ,c` as its parts, in lower case. */
export const listOf = (args: JsonObject, name: string): readonly string[] => textOf(args, name).split(',').map((part) => part.trim().toLowerCase()).filter((part) => part !== '');
