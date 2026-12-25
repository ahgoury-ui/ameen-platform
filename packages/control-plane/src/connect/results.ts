/** From the fields a person chose to what the gateway needs: a mapping that takes those and nothing else, their masks, and the shape of the outcome. */
import type { JsonObject, MappingRule, MaskRule } from '@ameen/kernel';
import type { ResultChoice } from './draft.js';

export interface ResultPlan {
  readonly mapping: readonly MappingRule[];
  readonly masks: readonly MaskRule[];
  readonly schema: JsonObject;
  /** Names that two fields of one place were both given. */
  readonly twice: readonly string[];
}

interface Field {
  readonly tokens: readonly string[];
  readonly choice: ResultChoice;
}
interface Built {
  readonly rules: MappingRule[];
  readonly properties: Record<string, JsonObject>;
  readonly masks: MaskRule[];
  readonly twice: string[];
}

/** One value and never an object: a field that was chosen cannot bring others with it. */
const SINGLE: JsonObject = { type: ['string', 'number', 'boolean', 'null'] };
const objectOf = (properties: Record<string, JsonObject>): JsonObject => ({ type: 'object', properties, additionalProperties: false });
const pointer = (tokens: readonly string[]): string => tokens.map((token) => `/${token}`).join('');
const NAME = /^\p{L}[\p{L}\p{N}_-]{0,59}$/u;
const maskAt = (path: string): MaskRule => ({ path, strategy: 'partial', keepLast: 4 });

function build(fields: readonly Field[]): Built {
  const built: Built = { rules: [], properties: {}, masks: [], twice: [] };
  const add = (name: string, rule: MappingRule, property: JsonObject): void => {
    if (Object.hasOwn(built.properties, name)) return void built.twice.push(name);
    built.rules.push(rule);
    built.properties[name] = property;
  };
  const lists = new Map<string, Field[]>();
  for (const { tokens, choice } of fields) {
    const star = tokens.indexOf('*');
    if (star >= 0) {
      const at = pointer(tokens.slice(0, star));
      lists.set(at, [...(lists.get(at) ?? []), { tokens: tokens.slice(star + 1), choice }]);
      continue;
    }
    add(choice.name, { to: `/${choice.name}`, from: pointer(tokens) }, SINGLE);
    if (choice.use === 'mask') built.masks.push(maskAt(`/${choice.name}`));
  }
  for (const [from, inside] of lists) {
    const single = inside.find(({ tokens }) => tokens.length === 0)?.choice;
    if (single) {
      add(single.name, { to: `/${single.name}`, from }, { type: 'array', items: SINGLE });
      if (single.use === 'mask') built.masks.push(maskAt(`/${single.name}/*`));
      continue;
    }
    const found = from.split('/').at(-1) ?? '';
    const wanted = NAME.test(found) && !['constructor', 'prototype'].includes(found) ? found : 'items';
    let name = wanted;
    for (let next = 2; Object.hasOwn(built.properties, name); next += 1) name = `${wanted}${next}`;
    const item = build(inside);
    add(name, { to: `/${name}`, from, each: item.rules }, { type: 'array', items: objectOf(item.properties) });
    built.masks.push(...item.masks.map((mask) => ({ ...mask, path: `/${name}/*${mask.path}` })));
    built.twice.push(...item.twice);
  }
  return built;
}

export function resultPlan(chosen: Readonly<Record<string, ResultChoice>>): ResultPlan {
  const { rules, properties, masks, twice } = build(Object.entries(chosen).filter(([, { use }]) => use !== 'leave_out').map(([at, choice]) => ({ tokens: at.slice(1).split('/'), choice })));
  // A mapping without a rule would hand on everything the system answers.
  if (rules.length === 0) return { mapping: [{ to: '/done', value: true }], masks: [], schema: objectOf({ done: { type: 'boolean' } }), twice };
  return { mapping: rules, masks, schema: objectOf(properties), twice };
}
export const isResultName = (name: string): boolean => NAME.test(name) && !['constructor', 'prototype'].includes(name);
