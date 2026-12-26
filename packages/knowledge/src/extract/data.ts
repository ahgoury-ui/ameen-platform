/** Reads JSON and CSV: every record becomes one text that says each field by its name. */
import { refused } from '../reading/refused.js';
import type { Collector } from './blocks.js';
import { NAMING, canHead } from './heads.js';
import { writeLines, type Line } from './table.js';

const MAX_DEPTH = 32;
/** Of one row of a table, or one plain list. */
export const MAX_FIELDS = 200;

const label = (key: string): string => key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
const scalar = (value: unknown): string | undefined => (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined);

interface Step {
  readonly value: unknown;
  readonly path: readonly string[];
}

/** One record: its own plain fields together. What it holds below comes after it, under its name. */
function recordOf({ value, path }: Step, into: Collector): Step[] {
  const own = scalar(value);
  if (own !== undefined) {
    into.row([[path.at(-1), own].filter((part) => part !== undefined && part !== '').join(': ')]);
    return [];
  }
  if (typeof value !== 'object' || value === null) return [];
  if (path.length >= MAX_DEPTH) throw refused('too_deep', `the data nests deeper than ${MAX_DEPTH} levels`);
  if (Array.isArray(value)) {
    const plain = value.length <= MAX_FIELDS && value.every((item) => scalar(item) !== undefined);
    if (!plain) return value.map((item: unknown) => ({ value: item, path: [...path, ''] }));
    if (value.length > 0) into.row([[path.filter((part) => part !== '').at(-1), value.join(', ')].filter((part) => part !== undefined).join(': ')]);
    return [];
  }
  const entries = Object.entries(value);
  const fields = entries.flatMap(([key, item]) => ((text) => (text === undefined || text.trim() === '' ? [] : [`${label(key)}: ${text}`]))(scalar(item)));
  const above = path.filter((part) => part !== '').at(-1);
  if (fields.length > 0) into.row([fields.join('; ')], [], above);
  return entries.filter(([, item]) => typeof item === 'object' && item !== null).map(([key, item]) => ({ value: item, path: [...path, label(key)] }));
}

export async function readJson(text: string, into: Collector): Promise<void> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw refused('malformed', 'the file is not valid JSON');
  }
  const rest: Step[] = [{ value, path: [] }];
  for (let next = rest.pop(); next; next = rest.pop()) {
    const below = recordOf(next, into);
    for (let at = below.length - 1; at >= 0; at -= 1) rest.push(below[at] as Step);
    if (into.pace.due(64)) await into.pace.rest();
  }
}

/**
 * What separates the fields: the sign that stands in most of the first lines, outside quotes. A
 * title above the names has none. A comma within a figure, `1,200`, counts only where no other sign
 * is there at all.
 */
function separatorOf(text: string): string {
  const lines = text.slice(0, 20_000).replace(/"[^"]*"/g, '').split('\n').slice(0, 20);
  const apart = lines.map((line) => line.replace(/(?<=\p{Nd}),(?=\p{Nd}{3}(?!\p{Nd}))/gu, ''));
  const count = (among: readonly string[], sign: string): number => among.filter((line) => line.includes(sign)).length;
  const found = ['\t', ';', ','].map((sign) => ({ sign, lines: count(apart, sign) + count(lines, sign) / 100 }));
  return found.reduce((best, one) => (one.lines > best.lines ? one : best)).sign;
}

/** An empty row is given as one without fields. */
async function* rowsOf(text: string, into: Collector): AsyncGenerator<string[]> {
  const separator = separatorOf(text);
  /** `blank`: of the field nothing but space was read. */
  let [row, field, from, quoted, blank]: [string[], string, number, boolean, boolean] = [[], '', 0, false, true];
  for (let at = 0; at <= text.length; at += 1) {
    const sign = text[at];
    if (quoted) {
      if (sign === undefined) throw refused('malformed', 'a quoted field of the table is never closed');
      if (sign !== '"') continue;
      field += text.slice(from, at);
      from = at + 1;
      if (text[at + 1] === '"') at += 1;
      else quoted = false;
      continue;
    }
    if (sign === '"' && blank && field === '') {
      [quoted, from] = [true, at + 1];
      continue;
    }
    if (sign !== separator && sign !== '\n' && sign !== undefined) {
      blank &&= sign.trim() === '';
      continue;
    }
    row.push((field + text.slice(from, at)).trim());
    [field, from, blank] = ['', at + 1, true];
    if (row.length > MAX_FIELDS) throw refused('malformed', `a row of the table has more than ${MAX_FIELDS} fields`);
    if (sign === separator) continue;
    yield row.some((item) => item !== '') ? row : [];
    row = [];
    if (into.pace.due(256)) await into.pace.rest();
  }
}

/**
 * The first row with more than one field names the columns, if it can: that is what the format has
 * it for. They hold up to an empty line, and to one with another number of fields, such as a title:
 * what follows may be another table. An upper row of names over an empty corner is a first row too.
 */
export async function readCsv(text: string, into: Collector): Promise<void> {
  let [lines, wide]: [Line[], number | undefined] = [[], undefined];
  const end = async (): Promise<void> => {
    if (lines.length > 0) await writeLines(into, lines);
    lines = [];
  };
  for await (const row of rowsOf(text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), into)) {
    if (row.length !== wide) await end();
    // Behind an empty line a row of texts may be names or not. The format says it of the first one only.
    const isFirst: boolean = wide === undefined && row.slice(1).some((field) => field !== '');
    if (isFirst || (wide !== undefined && row.length > 0)) wide = row.length;
    if (row.length > 0) lines.push({ cells: row, names: isFirst && NAMING.byLooks && canHead(row) });
  }
  await end();
}
