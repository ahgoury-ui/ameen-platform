/**
 * Dates and times a customer gives for a slot. A value is taken only when the whole answer was
 * read: one full date, for a moment also one time of day, and beside them nothing but a few words
 * that say nothing ("on", "at"). A date without a year, a numeric date that could be read two
 * ways, a time without a date, and an answer with any other word or figure left in it ("in the
 * evening", "or tomorrow", "London time") is not taken, and the question is asked again. Nothing
 * is guessed from what is left. Wall-clock times are times in the tenant's zone, which the
 * deployment names; without a zone only a value that states its own offset is taken.
 */
import { datesIn } from './grounding/dates.js';
import { foldDigits } from './text.js';

export interface When {
  /** The injected clock. */
  readonly now: number;
  /** The tenant's time zone, as an IANA name. */
  readonly zone?: string;
}

const two = (value: number): string => String(value).padStart(2, '0');
const real = (date: string): boolean => {
  const [y = 0, m = 0, d = 0] = date.split('-').map(Number);
  const made = new Date(Date.UTC(y, m - 1, d));
  return made.getUTCFullYear() === y && made.getUTCMonth() === m - 1 && made.getUTCDate() === d;
};

/** Minutes a zone is ahead of UTC at an instant. `undefined` for a zone the runtime does not know. */
function offsetAt(zone: string, instant: number): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(instant));
    const part = (type: string): number => Number(parts.find((one) => one.type === type)?.value);
    return Math.round((Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - instant) / 60_000);
  } catch {
    return undefined;
  }
}

/** The date in the zone at an instant, as `2027-01-05`. */
export function dateIn(zone: string, instant: number): string | undefined {
  const offset = offsetAt(zone, instant);
  return offset === undefined ? undefined : new Date(instant + offset * 60_000).toISOString().slice(0, 10);
}

const RELATIVE: readonly (readonly [RegExp, number])[] = [
  [/^(?:the )?day after tomorrow$|^بعد غد$/iu, 2],
  [/^tomorrow$|^غدا$|^غداً$|^بكرة$/iu, 1],
  [/^today$|^اليوم$/iu, 0],
  [/^yesterday$|^أمس$|^امس$/iu, -1],
];

function relativeDate(text: string, when: When): string | undefined {
  const days = RELATIVE.find(([pattern]) => pattern.test(text))?.[1];
  const today = days === undefined || when.zone === undefined ? undefined : dateIn(when.zone, when.now);
  if (days === undefined || today === undefined) return undefined;
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The one full date a text gives, and the text without it. */
function oneDate(text: string, when: When): { readonly date: string; readonly rest: string } | undefined {
  const found = datesIn(text);
  if (found.length === 0) {
    const word = /(?:^|\s)((?:the )?day after tomorrow|tomorrow|today|yesterday|بعد غد|غدا|غداً|بكرة|اليوم|أمس|امس)(?=$|\s|[,،])/iu.exec(text);
    const date = word?.[1] === undefined ? undefined : relativeDate(word[1], when);
    return date === undefined || !word ? undefined : { date, rest: text.slice(0, word.index) + text.slice(word.index + word[0].length) };
  }
  const [only] = found;
  if (found.length !== 1 || !only) return undefined;
  const full = [...new Set(only.forms.filter((form) => /^\d{4}-\d{2}-\d{2}$/.test(form) && real(form)))];
  // A numeric date that is a real date both ways round says two things.
  if (full.length !== 1) return undefined;
  return { date: full[0] as string, rest: `${text.slice(0, only.index)} ${text.slice(only.index + (only.dateLength ?? only.length))}` };
}

/** Words that say nothing beside a date or a time. It is the whole list: any other word that is left makes the answer no value. */
const FILLER = new Set(['on', 'at', 'for', 'the', 'please', 'في', 'يوم', 'بتاريخ', 'الساعة', 'رجاء']);

/** Whether what is left of an answer, after the date and the time were taken out of it, says nothing: only words of the list, spaces, commas and full stops. */
export function saysNothing(rest: string): boolean {
  return (rest.match(/[^\s,،.]+/gu) ?? []).every((word) => FILLER.has(word.toLowerCase()));
}

/** A date for a slot, as `2027-01-05`. */
export function dateFrom(written: string, when: When): string | undefined {
  const text = foldDigits(written.normalize('NFKC')).trim();
  // A moment was written where a day was asked for: the day is not guessed out of it.
  if (/\d[T ]\d{1,2}:\d{2}/.test(text)) return undefined;
  const found = oneDate(text, when);
  return found && saysNothing(found.rest) ? found.date : undefined;
}

const ISO_MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?\s?(Z|[+-]\d{2}:\d{2})$/u;
const CLOCK = /(?<![\d:])(\d{1,2})(?::(\d{2})(?::\d{2})?)?\s?(am|pm|a\.m\.|p\.m\.|ص|م|صباحا|صباحاً|مساء|مساءً)?(?![\d:\p{L}])/iu;

/** The one time of day a text gives, as hours and minutes, and the text without it. `7` alone is no time; `7 pm` and `19:00` are. */
function oneTime(text: string): { readonly hour: number; readonly minute: number; readonly rest: string } | undefined {
  const all = [...text.matchAll(new RegExp(CLOCK.source, 'giu'))].filter((match) => match[2] !== undefined || match[3] !== undefined);
  const [only] = all;
  if (all.length !== 1 || !only) return undefined;
  const [, h = '', m = '0', half] = only;
  const late = half !== undefined && /^(pm|p\.m\.|م|مساء|مساءً)$/iu.test(half);
  if (half !== undefined && (Number(h) < 1 || Number(h) > 12)) return undefined;
  const hour = half === undefined ? Number(h) : (Number(h) % 12) + (late ? 12 : 0);
  const minute = Number(m);
  const rest = `${text.slice(0, only.index)} ${text.slice((only.index ?? 0) + only[0].length)}`;
  return hour < 24 && minute < 60 ? { hour, minute, rest } : undefined;
}

const offsetText = (minutes: number): string => `${minutes < 0 ? '-' : '+'}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`;

/**
 * A moment for a slot, as the action gateway takes it: `2027-01-05T06:30:00+04:00`. A value that
 * states its own offset is kept as it is. Otherwise the date and the time are a wall-clock time in
 * the tenant's zone and get that zone's offset on that day.
 */
export function dateTimeFrom(written: string, when: When): string | undefined {
  const text = foldDigits(written.normalize('NFKC')).trim();
  const iso = ISO_MOMENT.exec(text);
  if (iso) {
    const [, date = '', h = '', m = '', s = '00', fraction = '', offset = ''] = iso;
    const value = `${date}T${h}:${m}:${s}${fraction}${offset}`;
    return real(date) && Number(h) < 24 && Number(m) < 60 && Number(s) < 60 && Number.isFinite(Date.parse(value)) ? value : undefined;
  }
  // `2027-01-05T06:30` is a date and a time of day, written together.
  const day = oneDate(text.replace(/^(\d{4}-\d{2}-\d{2})T(?=\d{2}:\d{2}$)/u, '$1 '), when);
  const time = day ? oneTime(day.rest) : undefined;
  // Whatever is left beside the date and the time has to say nothing: half a day, another day or a place is not guessed away.
  if (!day || !time || !saysNothing(time.rest) || when.zone === undefined) return undefined;
  const wall = Date.parse(`${day.date}T${two(time.hour)}:${two(time.minute)}:00Z`);
  const first = offsetAt(when.zone, wall);
  const offset = first === undefined ? undefined : offsetAt(when.zone, wall - first * 60_000);
  // An hour that a change of the clocks skips does not exist in the zone.
  if (offset === undefined || dateIn(when.zone, wall - offset * 60_000) !== day.date || offsetAt(when.zone, wall - offset * 60_000) !== offset) return undefined;
  return `${day.date}T${two(time.hour)}:${two(time.minute)}:00${offsetText(offset)}`;
}

/** Whether a text gives a date and no time: what a moment still needs is then asked for by name. */
export function lacksTime(written: string, when: When): boolean {
  const text = foldDigits(written.normalize('NFKC')).trim();
  const day = oneDate(text, when);
  return day !== undefined && oneTime(day.rest) === undefined;
}

/** Words that say that a time of day is meant in some other way than on the tenant's clock. */
const OTHER_CLOCK = /\b(?:gmt|utc|time|zone)\b|توقيت|[+-]\d{2}:\d{2}\b/iu;

/** The one day a whole message names, whatever else it says: `tomorrow`, or a full date. Two of them say nothing for sure. */
function dayIn(message: string, when: When): { readonly date: string; readonly rest: string } | undefined {
  const day = oneDate(foldDigits(message.normalize('NFKC')).replace(/(\d{4}-\d{2}-\d{2})T(?=\d{2}:\d{2})/gu, '$1 '), when);
  return day && oneDate(day.rest, when) === undefined && datesIn(day.rest).length === 0 ? day : undefined;
}

/** The day a message names, as `dateFrom` gives it. */
export const dateSaid = (message: string, when: When): string | undefined => dayIn(message, when)?.date;

/** The moment a message names: one day and one time of day, on the tenant's clock. */
export function momentSaid(message: string, when: When): string | undefined {
  const day = OTHER_CLOCK.test(message) ? undefined : dayIn(message, when);
  const time = day && oneTime(day.rest);
  return time ? dateTimeFrom(`${day.date} ${two(time.hour)}:${two(time.minute)}`, when) : undefined;
}
