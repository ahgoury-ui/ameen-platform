/** Values as words, and the difference between two of them. */
import type { Json, Row, Show } from './definition.js';
import type { TextKey, Texts } from './texts/en.js';

const isRow = (value: Json | undefined): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

export const compact = (value: Json): string => (typeof value === 'string' ? value : JSON.stringify(value));

/** A state of the platform in the language of the reader; one nobody named, as it is. */
export function stateOf(texts: Texts, value: string): string {
  const key = `v.${value}`;
  return Object.hasOwn(texts, key) ? texts[key as TextKey] : value;
}

export function timeOf(locale: string, value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
}

/** Undefined for what is not there. */
export function shown(value: Json | undefined, show: Show, locale: string, texts: Texts): string | undefined {
  if (value === undefined || value === null) return undefined;
  switch (show) {
    case 'time':
      return typeof value === 'string' ? timeOf(locale, value) : compact(value);
    case 'flag':
      return value === true ? texts['v.yes'] : texts['v.no'];
    case 'state':
      return stateOf(texts, compact(value));
    case 'stage':
      return stateOf(texts, Object.hasOwn(texts, `v.stage_${compact(value)}`) ? `stage_${compact(value)}` : compact(value));
    case 'waits':
      return texts[`w.${compact(value)}` as 'w.time'] ?? compact(value);
    case 'list':
      return Array.isArray(value) ? (value.length === 0 ? undefined : value.map(compact).join(texts['u.comma'])) : compact(value);
    case 'title': {
      if (!isRow(value)) return compact(value);
      return compact(value[locale.split('-')[0] as string] ?? value['en'] ?? Object.values(value)[0] ?? '');
    }
    case 'count':
      return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : compact(value);
    case 'day':
      return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(value)) : compact(value);
    case 'share':
      return typeof value === 'number' ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(value) : compact(value);
    default:
      return compact(value) === '' ? undefined : compact(value);
  }
}

/** Whether what `shown` gives for a value is a code or is written as JSON, and no text for a reader. */
export function isCode(value: Json | undefined, show: Show): boolean {
  if (show === 'code') return true;
  if (typeof value !== 'object' || value === null) return false;
  if (show === 'list' && Array.isArray(value)) return value.some((item) => typeof item === 'object');
  return show !== 'flag' && !(show === 'title' && isRow(value));
}

export interface Difference {
  readonly path: string;
  readonly now: string | undefined;
  readonly after: string | undefined;
}

/** The name of a member as a part of a way. What a way is made of is marked where it is part of a name, so that two ways are never written as one. */
const named = (name: string): string => (name === '' ? '""' : name.replace(/[\\."[\]]/g, '\\$&'));

/** The values inside a value, by the way to each: `a.b` for the member of an object, `a[0]` for the item of a list. */
function leaves(value: Json | undefined, path: string, into: Map<string, string>): void {
  if (value === undefined) return;
  if (Array.isArray(value) && value.length > 0) return value.forEach((item, index) => leaves(item as Json, `${path}[${index}]`, into));
  const inside = isRow(value) ? Object.entries(value) : [];
  if (inside.length === 0) return void into.set(path, JSON.stringify(value));
  for (const [name, item] of inside) leaves(item, path === '' ? named(name) : `${path}.${named(name)}`, into);
}

/** By name, and the items of a list in their order: the tenth behind the second. */
const inOrder = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);

/** What is different between two values, in the order of their names. */
export function differencesOf(now: Json | undefined, after: Json | undefined): readonly Difference[] {
  const [before, next] = [new Map<string, string>(), new Map<string, string>()];
  if (now !== null) leaves(now, '', before);
  if (after !== null) leaves(after, '', next);
  return [...new Set([...before.keys(), ...next.keys()])].filter((path) => before.get(path) !== next.get(path)).sort(inOrder).map((path) => ({ path, now: before.get(path), after: next.get(path) }));
}
