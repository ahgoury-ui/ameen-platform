/** What was typed into a form, as what the API takes. */
import { segment } from './api.js';
import { at, type Action, type Field, type Json, type Row } from './definition.js';
import type { TextKey } from './texts/en.js';

/** What an action is about: the row, with `row`, `first` and `last` in it as names of their own. */
export type Context = Row;
export type Typed = Readonly<Record<string, string>>;
export type Mistakes = Readonly<Record<string, TextKey>>;

export function contextOf(row: Row | undefined, first?: Json, last?: Json): Context {
  return { ...row, ...(row === undefined ? {} : { row }), ...(first === undefined ? {} : { first }), ...(last === undefined ? {} : { last }) };
}

const pretty = (value: Json): string => JSON.stringify(value, null, 2);

/** What a field holds before anybody has typed. */
export function startOf(field: Field, context: Context): string {
  const found = field.from === undefined ? undefined : at(context, field.from);
  if (found === undefined || found === null) return field.start ?? '';
  if (field.kind === 'json') return pretty(found);
  if (field.kind === 'lines') return Array.isArray(found) ? found.join('\n') : String(found);
  return typeof found === 'object' ? pretty(found) : String(found);
}

export const startsOf = (fields: readonly Field[], context: Context): Typed => Object.fromEntries(fields.map((field) => [field.name, startOf(field, context)]));

function readJson(text: string): { readonly value: Json } | { readonly mistake: TextKey } {
  try {
    const value = JSON.parse(text) as Json;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? { value } : { mistake: 'e.object' };
  } catch {
    return { mistake: 'e.json' };
  }
}

function readField({ kind, optional }: Field, typed: string): { readonly value?: Json } | { readonly mistake: TextKey } {
  if (kind === 'flag') return { value: typed === 'true' };
  if (typed.trim() === '') return optional ? {} : { mistake: 'e.required' };
  switch (kind) {
    case 'number':
      return /^\s*\d{1,15}\s*$/.test(typed) ? { value: Number(typed) } : { mistake: 'e.number' };
    case 'lines':
      return { value: typed.split('\n').map((line) => line.trim()).filter((line) => line !== '') };
    case 'json':
    case 'file':
      return readJson(typed);
    default:
      return { value: kind === 'long' ? typed.trim() : typed };
  }
}

export type Request = { readonly path: string; readonly input: Row } | { readonly mistakes: Mistakes };

/** The request an action makes, or what is wrong with what was typed. */
export function requestOf(action: Action, typed: Typed, context: Context): Request {
  const values: Record<string, Json> = {};
  const mistakes: Record<string, TextKey> = {};
  for (const [name, value] of Object.entries(action.fixed ?? {})) {
    const given = typeof value === 'string' && value.startsWith('$') ? at(context, value.slice(1)) : value;
    if (given !== undefined) values[name] = given;
  }
  for (const field of action.fields ?? []) {
    const read = readField(field, typed[field.name] ?? '');
    if ('mistake' in read) mistakes[field.name] = read.mistake;
    else if (read.value !== undefined) values[field.name] = read.value;
  }
  if (Object.keys(mistakes).length > 0) return { mistakes };
  // A name of the path that was typed in belongs to the path and not to the body.
  const path = action.path.replace(/:([a-z]+)/gi, (_, name: string) => {
    const own = values[name];
    if (own !== undefined && action.fields?.some((field) => field.name === name)) {
      delete values[name];
      return segment(String(own));
    }
    return segment(String(at(context, action.names?.[name] ?? name) ?? ''));
  });
  return { path, input: action.body ? action.body(values, context['row'] as Row | undefined) : values };
}

/** The path of something that is read about a row. */
export const pathFor = (path: string, context: Context): string => path.replace(/:([a-z]+)/gi, (_, name: string) => segment(String(at(context, name) ?? '')));
