/** Checks what a person says about a source or an answer. Fails closed: anything unknown is refused. */
import { refusal, type Reason } from '../common.js';
import { clean, oneLine } from '../text/clean.js';
import type { Origin, Terms } from './types.js';

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const LABEL = /^[a-z][a-z0-9_-]{0,31}$/;
const LOCALE = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;
const MAX_LABELS = 8;

export const wrong = (detail: string, reason: Reason = 'field'): Error => refusal(reason, detail);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function onlyKeys(value: unknown, label: string, keys: readonly string[]): Record<string, unknown> {
  if (!isObject(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) throw wrong(`${label} holds exactly ${keys.join(', ')}`);
  return value;
}

export function checkId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw wrong('a name has 1 to 48 small letters, digits and hyphens');
  return value;
}

export function checkLine(value: unknown, label: string, most: number): string {
  const text = typeof value === 'string' && value.length <= 4 * most ? oneLine(clean(value).text) : '';
  if (text === '' || text.length > most) throw wrong(`${label} has 1 to ${most} characters`);
  return text;
}

export function checkLabels(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_LABELS || value.some((label) => typeof label !== 'string' || !LABEL.test(label) || label === 'public')) throw wrong(`labels are up to ${MAX_LABELS} words of small letters, digits, _ and -; none means everybody`);
  return [...new Set(value as string[])].sort();
}

export function checkLocale(value: unknown): string {
  if (typeof value !== 'string' || !LOCALE.test(value)) throw wrong('the language is a tag such as en or ar');
  return value;
}

export function checkTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw wrong('an expiry is a date, or a time in UTC');
  return new Date(time).toISOString();
}

/** An address as it is asked for: `https`, without credentials. Whether it may be reached is the outbound guard's to say. */
export function checkUrl(value: unknown): string {
  const url = typeof value === 'string' && value.length <= 2048 && URL.canParse(value) ? new URL(value) : undefined;
  // `http` to this machine is for demonstrations; the guard refuses it wherever the operator did not list it.
  const local = url?.protocol === 'http:' && url.hostname === 'localhost';
  if (!url || (url.protocol !== 'https:' && !local) || url.username !== '' || url.password !== '') throw wrong('an address begins with https:// and holds no name or password', 'address_refused');
  url.hash = '';
  return url.href;
}

/** A source could once say that changed text is used at once. Every change waits for a person now, whatever it says. */
export const withoutChoice = <T extends object>({ onChange: _said, ...origin }: T & { readonly onChange?: unknown }): Omit<T, 'onChange'> => origin;

function checkOrigin(value: unknown): Origin {
  if (isObject(value) && value['kind'] === 'file') return { kind: 'file', name: checkLine(onlyKeys(value, 'the origin', ['kind', 'name'])['name'], 'the name of the file', 200) };
  const { kind, url, refreshHours } = onlyKeys(isObject(value) ? withoutChoice(value) : value, 'the origin', ['kind', 'url', 'refreshHours']);
  if (kind !== 'url') throw wrong('an origin is a file or an address');
  if (refreshHours !== null && (!Number.isSafeInteger(refreshHours) || (refreshHours as number) < 1 || (refreshHours as number) > 8760)) throw wrong('an address is asked again every 1 to 8760 hours');
  return { kind, url: checkUrl(url), refreshHours: refreshHours as number | null };
}

export function checkTerms(value: unknown): Terms {
  const { title, locale, labels, expiresAt, origin } = onlyKeys(value, 'what is said about a source', ['title', 'locale', 'labels', 'expiresAt', 'origin']);
  return { title: checkLine(title, 'a title', 200), locale: checkLocale(locale), labels: checkLabels(labels), expiresAt: checkTime(expiresAt), origin: checkOrigin(origin) };
}
