/**
 * What the platform does, laid beside what laws and standards ask for. It is data that somebody
 * read and wrote down, with a mark for how far each row was confirmed and with the gaps in it; this
 * only reads it and refuses what contradicts itself. It decides nothing and claims nothing.
 * See docs/decisions/0114-frameworks-as-data.md.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError } from '@ameen/kernel';

/** `platform`: it contributes. `not_met`: a gap of the platform. `customer`: for whoever uses it to do. */
export const FITS = Object.freeze(['platform', 'not_met', 'customer', 'not_applicable'] as const);
/** `confirmed`: read in the publisher's own text. `secondary`: known from others. `not_confirmed`: neither. */
export const MARKS = Object.freeze(['confirmed', 'secondary', 'not_confirmed'] as const);
export type Fit = (typeof FITS)[number];
export type Mark = (typeof MARKS)[number];

export interface Control {
  readonly id: string;
  readonly title: string;
  /** What it does not do, and what a setting can switch off. Shown wherever a clause rests on it. */
  readonly limits?: string;
  /** Files of the repository in which it can be looked at: guides, decisions, tests. */
  readonly shownBy: readonly string[];
  /** Types of records of the ledger that show it at work, such as `consent.*`; `receipt` and `checkpoint` are kinds of their own. */
  readonly records: readonly string[];
  /** Set when the records are on the platform's own ledger, and so in no pack of a tenant. */
  readonly ledger?: 'platform';
}

export interface FrameworkRow {
  /** The number of the clause, as its publisher writes it. */
  readonly ref: string;
  /** What it is about, in few words of our own. */
  readonly subject: string;
  readonly part?: string;
  readonly appliesFrom?: string;
  readonly controls: readonly string[];
  readonly fit: readonly Fit[];
  readonly mark: Mark;
  readonly sources: readonly string[];
  readonly note?: string;
}

export interface Framework {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly note: string;
  readonly sources: Readonly<Record<string, { readonly title: string; readonly url: string; readonly opened: string }>>;
  readonly rows: readonly FrameworkRow[];
}

export interface Frameworks {
  readonly controls: readonly Control[];
  readonly frameworks: readonly Framework[];
}

export const NO_FRAMEWORKS: Frameworks = Object.freeze({ controls: Object.freeze([]), frameworks: Object.freeze([]) });

type Fields = Readonly<Record<string, unknown>>;
const FRAMEWORK_ID = /^[a-z][a-z0-9-]{1,40}$/;
const CONTROL_ID = /^K\d{2,3}$/;
const RECORD_TYPE = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*(?:\.\*)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const refuse = (where: string, what: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `frameworks: ${where}: ${what}`);

function fields(value: unknown, where: string, needed: readonly string[], more: readonly string[] = []): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw refuse(where, 'is not an object');
  for (const key of needed) if (!Object.hasOwn(value, key)) throw refuse(where, `has no ${key}`);
  for (const key of Object.keys(value)) if (![...needed, ...more].includes(key)) throw refuse(where, `has a member ${key} that is not known`);
  return value as Fields;
}

function text(value: unknown, where: string, pattern = /\S/): string {
  if (typeof value !== 'string' || value.length > 2000 || !pattern.test(value)) throw refuse(where, 'is not a usable text');
  return value;
}

function texts(value: unknown, where: string, pattern?: RegExp): readonly string[] {
  if (!Array.isArray(value)) throw refuse(where, 'is not a list');
  const list = value.map((one, index) => text(one, `${where}[${index}]`, pattern));
  if (new Set(list).size !== list.length) throw refuse(where, 'names something twice');
  return list;
}

function checkControl(value: unknown, index: number): Control {
  const where = `control ${index + 1}`;
  const control = fields(value, where, ['id', 'title', 'shownBy', 'records'], ['ledger', 'limits']);
  text(control['id'], `${where}: id`, CONTROL_ID);
  text(control['title'], `${where}: title`);
  if (control['limits'] !== undefined) text(control['limits'], `${where}: limits`);
  if (texts(control['shownBy'], `${where}: shownBy`, /^[A-Za-z0-9._/-]+$/).length === 0) throw refuse(where, 'nothing shows it');
  texts(control['records'], `${where}: records`, RECORD_TYPE);
  if (control['ledger'] !== undefined && control['ledger'] !== 'platform') throw refuse(where, 'names a ledger that is not known');
  return value as Control;
}

/** A row that says the platform contributes names with what, and one that names something says that it does: neither is left to the reader to notice. */
function checkRow(value: unknown, where: string, known: ReadonlySet<string>, sources: ReadonlySet<string>): FrameworkRow {
  const row = fields(value, where, ['ref', 'subject', 'controls', 'fit', 'mark', 'sources'], ['part', 'appliesFrom', 'note']);
  for (const key of ['ref', 'subject', 'part', 'appliesFrom', 'note']) if (row[key] !== undefined) text(row[key], `${where}: ${key}`);
  const [controls, fit, from] = [texts(row['controls'], `${where}: controls`), texts(row['fit'], `${where}: fit`), texts(row['sources'], `${where}: sources`)];
  const unknown = [...controls.filter((id) => !known.has(id)), ...fit.filter((one) => !(FITS as readonly string[]).includes(one)), ...from.filter((id) => !sources.has(id))];
  if (unknown.length > 0) throw refuse(where, `names ${unknown.join(', ')}, which is not known`);
  if (fit.length === 0) throw refuse(where, 'does not say whose it is');
  if (fit.includes('platform') !== controls.length > 0) throw refuse(where, 'says that the platform contributes without saying by what, or the other way round');
  if (!(MARKS as readonly unknown[]).includes(row['mark'])) throw refuse(where, 'does not say how far it was confirmed');
  if (row['mark'] !== 'not_confirmed' && from.length === 0) throw refuse(where, 'is marked as confirmed by nothing');
  return value as FrameworkRow;
}

function checkFramework(value: unknown, file: string, known: ReadonlySet<string>): Framework {
  const framework = fields(value, file, ['id', 'name', 'kind', 'note', 'sources', 'rows']);
  if (`${text(framework['id'], `${file}: id`, FRAMEWORK_ID)}.json` !== file) throw refuse(file, 'is not named as what it holds');
  for (const key of ['name', 'kind', 'note']) text(framework[key], `${file}: ${key}`);
  const sources = framework['sources'];
  if (typeof sources !== 'object' || sources === null || Array.isArray(sources)) throw refuse(file, 'has no sources');
  for (const [id, one] of Object.entries(sources)) {
    const source = fields(one, `${file}: source ${id}`, ['title', 'url', 'opened']);
    text(source['title'], `${file}: source ${id}`);
    text(source['url'], `${file}: source ${id}`, /^https:\/\/\S+$/);
    text(source['opened'], `${file}: source ${id}`, DAY);
  }
  const rows = framework['rows'];
  if (!Array.isArray(rows) || rows.length === 0) throw refuse(file, 'has no rows');
  const checked = rows.map((row, index) => checkRow(row, `${file}: row ${index + 1}`, known, new Set(Object.keys(sources))));
  if (new Set(checked.map(({ part, ref }) => `${part ?? ''}\n${ref}`)).size !== checked.length) throw refuse(file, 'has a clause twice');
  return value as Framework;
}

/** `files` by their names: `controls.json`, and one for each framework. */
export function readFrameworks(files: ReadonlyMap<string, unknown>): Frameworks {
  const list = files.get('controls.json');
  if (!Array.isArray(list)) throw refuse('controls.json', 'is missing or is not a list');
  const controls = list.map(checkControl);
  const known = new Set(controls.map(({ id }) => id));
  if (known.size !== controls.length) throw refuse('controls.json', 'has a control twice');
  const frameworks = [...files].filter(([name]) => name !== 'controls.json').sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => checkFramework(value, name, known));
  return Object.freeze({ controls, frameworks });
}

/** The tables of a directory. None where there is no such directory; one that is damaged is refused. */
export async function loadFrameworks(directory: string): Promise<Frameworks> {
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith('.json'));
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return NO_FRAMEWORKS;
    throw refuse(directory, 'cannot be read');
  }
  const files = new Map<string, unknown>();
  for (const name of names) {
    try {
      files.set(name, JSON.parse(await readFile(join(directory, name), 'utf8')));
    } catch {
      throw refuse(name, 'cannot be read as JSON');
    }
  }
  return readFrameworks(files);
}

/** How a framework stands, in numbers. A gap is counted as one wherever a list of frameworks is shown. */
export function standingOf({ rows }: Framework): { readonly rows: number; readonly fit: Readonly<Record<Fit, number>>; readonly mark: Readonly<Record<Mark, number>> } {
  const count = <K extends string>(names: readonly K[], holds: (row: FrameworkRow, name: K) => boolean): Record<K, number> => Object.fromEntries(names.map((name) => [name, rows.filter((row) => holds(row, name)).length])) as Record<K, number>;
  return { rows: rows.length, fit: count(FITS, (row, name) => row.fit.includes(name)), mark: count(MARKS, (row, name) => row.mark === name) };
}

/** Whether a record of a ledger is one of those a control names. */
export const isShownBy = (pattern: string, type: string): boolean => (pattern.endsWith('.*') ? type.startsWith(pattern.slice(0, -1)) : type === pattern);
