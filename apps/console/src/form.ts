/** What was typed into a form, as what the API takes. */
import { segment } from './api.js';
import { at, type Action, type Column, type Field, type Json, type Row } from './definition.js';
import type { TextKey, Texts } from './texts/en.js';
import { shown } from './values.js';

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
  if (field.is !== undefined) return String(found === field.is);
  if (field.kind === 'json') return pretty(found);
  if (field.kind === 'lines') return Array.isArray(found) ? found.join('\n') : String(found);
  return typeof found === 'object' ? pretty(found) : String(found);
}

/** The field with what can be chosen in it, when that was read first. */
export function withChoices(field: Field, context: Context, locale: string, texts: Texts): Field {
  if (field.among === undefined) return field;
  const found = at(context, field.among);
  const words = Object.fromEntries((Array.isArray(found) ? found : []).map((one: Json) => [String(at(one, 'name')), shown(at(one, 'title'), 'title', locale, texts) ?? String(at(one, 'name'))]));
  return { ...field, choices: Object.keys(words), words };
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
  // A list that was emptied is an empty list, and not one that nobody mentioned.
  if (typed.trim() === '') return !optional ? { mistake: 'e.required' } : kind === 'lines' ? { value: [] } : {};
  switch (kind) {
    case 'number':
      return /^\s*\d{1,15}\s*$/.test(typed) ? { value: Number(typed) } : { mistake: 'e.number' };
    case 'lines':
      return { value: typed.split('\n').map((line) => line.trim()).filter((line) => line !== '') };
    case 'json':
    case 'file':
    case 'document':
    case 'figures':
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

/** What was read after the form was filled in, and what for. */
export interface Checked {
  readonly path: string;
  readonly answer: Json;
}
export type Step = { readonly at: 'fix'; readonly mistakes: Mistakes } | { readonly at: 'check'; readonly path: string } | { readonly at: 'send'; readonly path: string; readonly input: Row };

/** What pressing the button does: nothing is sent before what it is about was read, and what was read for other values does not count. */
export function stepOf(action: Action, typed: Typed, context: Context, checked: Checked | undefined): Step {
  const request = requestOf(action, typed, context);
  if ('mistakes' in request) return { at: 'fix', mistakes: request.mistakes };
  const path = checkPath(action, typed);
  return path !== undefined && checked?.path !== path ? { at: 'check', path } : { at: 'send', ...request };
}

export const checkPath = ({ check }: Action, typed: Typed): string | undefined => check && pathFor(check.path, { id: typed[check.typed] ?? '' });

export interface About {
  /** A change, with what would be different. */
  readonly changes: readonly Row[];
  readonly facts: readonly Column[];
  /** Whatever was read and has no form of its own. */
  readonly rest: Json | undefined;
}

const isChange = (value: Json | undefined): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value) && 'change' in value;

/** Everything that is shown above the question: the row it is about, and what was read for it. Nothing that was read is left out in silence. */
export function aboutOf(action: Action, context: Context, columns: readonly Column[], checked: Json | undefined): About {
  const first = context['first'];
  const inFields = (action.fields ?? []).some(({ from }) => from?.startsWith('first.'));
  return {
    changes: [first, checked].filter(isChange),
    facts: [...columns, ...(action.shows ?? [])],
    rest: checked !== undefined && !isChange(checked) ? checked : first !== undefined && !isChange(first) && action.shows === undefined && !inFields ? first : undefined,
  };
}

/** Whether a dialog may go. A request that is under way may bring something that is shown only once, and so may what is shown now. */
/** What a screen shows and remembers. A new round reads its blocks again. */
export interface Shown {
  readonly round: number;
  readonly last: Json | undefined;
}

/** After a dialog was closed. `sent`: something was asked for that writes. Refused or not, what the screen shows may not be what is there. */
export function afterDialog(now: Shown, action: Action, answer: Json | undefined, sent: boolean): Shown {
  if (action.method === 'GET' || (answer === undefined && !sent)) return now;
  // The digest of a file that was checked is asked for by what comes next. A secret is never kept.
  const kept = typeof answer === 'object' && answer !== null && 'digest' in answer ? { digest: answer['digest'] as Json } : now.last;
  return { round: now.round + 1, last: kept };
}

export const mayClose = (stage: 'preparing' | 'busy' | 'asking' | 'answered' | 'stuck', action: Action, meant: boolean): boolean => stage !== 'busy' && (stage !== 'answered' || action.answer !== 'secret' || meant);
