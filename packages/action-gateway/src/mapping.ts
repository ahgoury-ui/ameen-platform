/**
 * Declarative mapping between an action's arguments or result and what a system takes or gives.
 * A rule writes one value to one place: a value copied by pointer, a text built from a template,
 * or a constant. There is no code in a mapping: a template is literal text with `{{/pointer}}`
 * placeholders and nothing else. Encoding for the place a value ends up in (a URL, a header, a
 * statement parameter) is the work of the connector that puts it there, never of the mapping.
 */
import type { JsonObject, JsonValue, MappingRule } from '@ameen/kernel';
import { invalid, isRecord } from './common.js';
import { Hidden, copyTree } from './mask.js';
import { getAt, parsePointer, setAt } from './pointer.js';

const MAX_RULES = 64;
const MAX_TEMPLATE_CHARS = 2048;
const MAX_TEXT_CHARS = 8192;

type Part = string | readonly string[];

interface Compiled {
  readonly to: readonly string[];
  readonly from?: readonly string[];
  readonly template?: readonly Part[];
  readonly value?: JsonValue;
}

export type Mapping = readonly Compiled[];

/** Literal text and pointers, in order. `validation_failed` for an unclosed or empty placeholder. */
function parseTemplate(template: unknown): readonly Part[] {
  if (typeof template !== 'string' || template.length > MAX_TEMPLATE_CHARS) throw invalid('mapping_template_invalid');
  const parts: Part[] = [];
  let rest = template;
  while (rest.length > 0) {
    const open = rest.indexOf('{{');
    if (open < 0) {
      parts.push(rest);
      break;
    }
    const close = rest.indexOf('}}', open);
    if (close < 0) throw invalid('mapping_template_invalid');
    if (open > 0) parts.push(rest.slice(0, open));
    const pointer = rest.slice(open + 2, close);
    if (pointer === '') throw invalid('mapping_template_invalid');
    parts.push(parsePointer(pointer));
    rest = rest.slice(close + 2);
  }
  if (parts.some((part) => typeof part === 'string' && part.includes('}}'))) throw invalid('mapping_template_invalid');
  return parts;
}

function compileRule(rule: unknown): Compiled {
  if (!isRecord(rule) || Object.keys(rule).some((key) => !['to', 'from', 'template', 'value'].includes(key))) throw invalid('mapping_rule_invalid');
  const sources = ['from', 'template', 'value'].filter((key) => rule[key] !== undefined);
  if (sources.length !== 1) throw invalid('mapping_rule_invalid');
  const to = parsePointer(rule['to']);
  if (to.length === 0) throw invalid('mapping_rule_invalid');
  if (rule['from'] !== undefined) return { to, from: parsePointer(rule['from']) };
  if (rule['template'] !== undefined) return { to, template: parseTemplate(rule['template']) };
  return { to, value: structuredClone(rule['value']) as JsonValue };
}

/** Checks a list of mapping rules and prepares it for use. `validation_failed` when any rule is not a rule. */
export function compileMapping(rules: unknown): Mapping {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw invalid('mapping_invalid');
  return (rules as readonly MappingRule[]).map(compileRule);
}

/** The text of a template over a source, or `undefined` when a value it needs is not there. */
function fill(template: readonly Part[], source: JsonValue): string | undefined {
  let text = '';
  for (const part of template) {
    if (typeof part === 'string') {
      text += part;
      continue;
    }
    const found: unknown = getAt(source, part);
    // Of a hidden value a text gets what may be seen of it, and a place that is dropped counts as not there.
    const value = found instanceof Hidden ? found.shown() : (found as JsonValue | undefined);
    if (value === undefined || value === null) return undefined;
    // Only a single value has one text. A list or an object in a template is a mistake of the mapping, not something to guess at.
    if (typeof value === 'object') throw invalid('mapping_value_not_scalar');
    if (typeof value === 'number' && !Number.isFinite(value)) throw invalid('mapping_value_not_scalar');
    text += String(value);
    if (text.length > MAX_TEXT_CHARS) throw invalid('mapping_text_too_long');
  }
  return text;
}

/**
 * Builds a new object from the source. A rule whose source value is missing or `null` writes
 * nothing: whether the place it would have filled is required is decided by whoever reads the
 * result. Later rules write over earlier ones.
 *
 * The source may be a result in which values are hidden (./mask.ts). A hidden value is copied as
 * it is and stays hidden where it lands; a pointer into one finds nothing; nothing is written
 * into one. The source is read as it was received: no place in it has moved.
 */
export function mapTree(mapping: Mapping, source: unknown): Record<string, unknown> {
  const target: Record<string, unknown> = {};
  for (const rule of mapping) {
    const value: unknown = rule.from ? getAt(source as JsonValue, rule.from) : rule.template ? fill(rule.template, source as JsonValue) : rule.value;
    if (value === undefined || (rule.value === undefined && value === null)) continue;
    setAt(target, rule.to, copyTree(value) as JsonValue);
  }
  return target;
}

/** A mapping over plain JSON, such as the arguments of an action. */
export const applyMapping = (mapping: Mapping, source: JsonValue): JsonObject => mapTree(mapping, source) as JsonObject;
