/**
 * The answer of a turn as a person would say it. The words and the figures are those of the
 * answer; what changes is what stands around a figure: a code becomes the name of its currency, a
 * date gets its month, an order number is spelled, a web address is not read aloud. No model takes
 * part. Each line is held against what was written, and where a figure would not be the same the
 * line is said as it stands. Decision 0125.
 */
import type { TurnResponse } from '@ameen/kernel';
import { choicesOf, linesLeft } from '../whatsapp/render.js';
import { splitText } from '../whatsapp/split.js';
import { isArabic } from '../whatsapp/words.js';
import { figuresOf } from './figures.js';
import { voiceWords } from './words.js';

/** About forty seconds. */
export const MOST_AT_ONCE = 600;

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
/** Codes that are words when somebody writes in capitals. */
const RATHER_WORDS = new Set(['ALL', 'TOP', 'CUP', 'MOP', 'GEL']);
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const END = String.raw`(?![\p{L}\p{N}]|[.,]\d)`;
const START = String.raw`(?<![\p{L}\p{N}]|\d[.,])`;
const BETWEEN = String.raw`(?:-|[ \u00a0]?\u2013[ \u00a0]?)`;
/**
 * The signs behind which the first figures of a number are hidden, in groups. No two parts of these
 * take the same sign in more than one way, and what stands before no number is taken all the same,
 * so that it is not looked at again from every sign in it: a line of nothing but such signs must
 * not hold the server.
 */
const HIDES = String.raw`[*•●xX]{2,}`;
const STARS = String.raw`(?<![*•●])[*•●]{2}(?:[*•●]|${HIDES})?`;
const CROSSES = String.raw`(?<![\p{L}\p{N}])[xX]{4}(?:[xX]|${HIDES})?`;
const PIECES = new RegExp([
  String.raw`(?<url>https?:\/\/[^\s)»”"]+)`,
  String.raw`(?:${STARS}|${CROSSES})(?:[ -]${HIDES})*[ -]?(?<masked>\d{2,6})${END}`,
  String.raw`${START}(?<date>\d{4}-\d{2}-\d{2})(?:T(?<time>\d{2}:\d{2})(?<seconds>:\d{2}(?:\.\d+)?)?(?<zone>Z|[+-]\d{2}:\d{2})?)?${END}`,
  String.raw`${START}(?<bothFirst>[A-Z]{3})[ \u00a0]?(?<lowBoth>${NUMBER})${BETWEEN}\k<bothFirst>[ \u00a0]?(?<highBoth>${NUMBER})${END}`,
  String.raw`${START}(?<lowEach>${NUMBER})[ \u00a0]?(?<bothLast>[A-Z]{3})${BETWEEN}(?<highEach>${NUMBER})[ \u00a0]?\k<bothLast>${END}`,
  String.raw`${START}(?<rangeCode>[A-Z]{3})[ \u00a0]?(?<low>${NUMBER})${BETWEEN}(?<high>${NUMBER})${END}`,
  String.raw`${START}(?<lowFirst>${NUMBER})${BETWEEN}(?<highFirst>${NUMBER})[ \u00a0]?(?<codeLast>[A-Z]{3})${END}`,
  String.raw`${START}(?<codeBefore>[A-Z]{3})[ \u00a0]?(?<sumAfter>-?(?:${NUMBER}))${END}`,
  String.raw`${START}(?<sumBefore>${NUMBER})[ \u00a0]?(?<codeAfter>[A-Z]{3})${END}`,
  String.raw`${START}(?<name>\p{Script=Latin}[\p{Script=Latin}\d]*(?:-[\p{Script=Latin}\d]+)*)${END}`,
  String.raw`${START}(?<grouped>\d{1,3}(?:,\d{3})+(?:\.\d+)?)${END}`,
  String.raw`${START}(?<long>\d{5,})${END}`,
  String.raw`${STARS}(?:[ -]${HIDES})*(?![ -]?[\p{L}\p{N}])`,
].join('|'), 'gu');

/** A number with more decimals than this is no sum. */
const MOST_DECIMALS = 20;
/** Each is made once: it takes longer than all the rest of a line, and a line can hold hundreds of sums. */
const kept = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function formatOf<T extends Intl.NumberFormat | Intl.DateTimeFormat>(name: string, make: () => T): T {
  const found = (kept.get(name) as T | undefined) ?? make();
  kept.set(name, found);
  return found;
}
const decimalsOf = (code: string): number | undefined => formatOf(code, () => new Intl.NumberFormat('en', { style: 'currency', currency: code })).resolvedOptions().maximumFractionDigits;

const plain = (number: string): string => number.replaceAll(',', '').replace(/\.0+$/, '');
const spelled = (run: string): string => [...run].join(' ');

/** The codes of the currencies the tenant's own packs count in. */
export type OwnCurrencies = ReadonlySet<string>;
const NONE: OwnCurrencies = new Set();

/**
 * Whether it is surely a sum: beside the tenant's own currency every number is one. Of any other
 * code it must be written with exactly the decimals of its currency, or with groups where that has
 * none: "TRY 3 times" and "24 CAD drawings" are none, and what may be either is said as it is
 * written.
 */
function isSum(code: string, sum: string, own: OwnCurrencies): boolean {
  if (!CURRENCIES.has(code) || RATHER_WORDS.has(code)) return false;
  const written = /\.(\d+)$/.exec(sum)?.[1]?.length ?? 0;
  if (own.has(code)) return written <= MOST_DECIMALS;
  const digits = decimalsOf(code);
  return digits === 0 ? /^-?\d{1,3}(?:,\d{3})+$/.test(sum) : written === digits;
}

function money(code: string, sum: string, language: string, whole: string, own: OwnCurrencies): string {
  if (!isSum(code, sum, own)) return whole.replace(sum, plain(sum));
  const number = plain(sum);
  const digits = /\.(\d+)$/.exec(number)?.[1]?.length ?? 0;
  const format = formatOf(`${language} ${code} ${digits}`, () => new Intl.NumberFormat(language, { style: 'currency', currency: code, currencyDisplay: 'name', useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }));
  return format.format(number as `${number}`).replace(/\p{Cf}/gu, '');
}

function dated(date: string, language: string): string | undefined {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) return undefined;
  const parts = new Map(formatOf(language, () => new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })).formatToParts(at).map(({ type, value }) => [type, value]));
  return `${parts.get('day')} ${parts.get('month')} ${parts.get('year')}`;
}

/** An order number and the like, when it has three digits in a row: short groups of letters and every digit one by one. */
function named(name: string): string {
  if (!/\d{3}/.test(name)) return name;
  return name.split('-').map((group) => (/\d/.test(group) || group.length <= 3 ? group.replace(/\d+/g, (run) => ` ${spelled(run)} `).replace(/\p{Script=Latin}+/gu, (run) => (run.length <= 3 ? spelled(run.toUpperCase()) : run)).replace(/ +/g, ' ').trim() : group)).join(', ');
}

function said(line: string, locale: string, link: 'link' | 'linkCall', own: OwnCurrencies): string {
  const language = `${isArabic(locale) ? 'ar' : 'en'}-u-nu-latn`;
  return line.replace(PIECES, (whole: string, ...found: unknown[]) => {
    const { url, masked, date, time, seconds, zone, bothFirst, lowBoth, highBoth, bothLast, lowEach, highEach, rangeCode, low, high, lowFirst, highFirst, codeLast, codeBefore, sumAfter, codeAfter, sumBefore, name, grouped, long } = found.at(-1) as Record<string, string | undefined>;
    if (url !== undefined) return voiceWords(link, locale);
    if (masked !== undefined) return `${voiceWords('ending', locale)} ${spelled(masked)}`;
    if (date !== undefined) {
      const day = dated(date, language);
      if (day === undefined) return whole;
      const clock = time === undefined ? '' : `, ${time}${seconds === undefined || /^:00(?:\.0+)?$/.test(seconds) ? '' : seconds}${zone === undefined ? '' : ` UTC${zone === 'Z' ? '' : ` ${zone}`}`}`;
      return `${day}${clock}`;
    }
    const [code, from, to] = [bothFirst ?? bothLast ?? rangeCode ?? codeLast, lowBoth ?? lowEach ?? low ?? lowFirst, highBoth ?? highEach ?? high ?? highFirst];
    if (code !== undefined && from !== undefined && to !== undefined) {
      // From the larger to the smaller is no range that anybody would say: nobody knows what is meant.
      const isRange = isSum(code, from, own) && isSum(code, to, own) && Number(plain(from)) <= Number(plain(to));
      return isRange ? `${plain(from)} ${voiceWords('upTo', locale)} ${money(code, to, language, to, own)}` : whole;
    }
    if (codeBefore !== undefined && sumAfter !== undefined) return money(codeBefore, sumAfter, language, whole, own);
    if (codeAfter !== undefined && sumBefore !== undefined) return money(codeAfter, sumBefore, language, whole, own);
    if (name !== undefined) return named(name);
    if (grouped !== undefined) return plain(grouped);
    return long === undefined ? whole : spelled(long);
  });
}

/** One written line as it is said. */
export function spokenLine(written: string, locale: string, link: 'link' | 'linkCall' = 'link', own: OwnCurrencies = NONE): string {
  const line = written.replace(/^\s*[-•*]\s+/u, '').replace(/^(\s*\d{1,3})[.)]\s+/u, '$1: ').trim();
  if (line === '') return '';
  const spoken = said(line, locale, link, own);
  const same = figuresOf(spoken).join(' ') === figuresOf(line).join(' ');
  const sentence = same ? spoken : line;
  return /[.!?:;\u2026\u061f\u06d4\u061b]["”»)]*$/u.test(sentence) ? sentence : `${sentence}.`;
}

export interface Spoken {
  /** What is said, one after the other. Empty when there is nothing to say. */
  readonly parts: readonly string[];
  /** It asks for something: all of it is said at once. Otherwise the first part, and the rest when it is wanted. */
  readonly whole: boolean;
}

type Answer = Pick<TurnResponse, 'text' | 'ui' | 'citations' | 'locale' | 'disclosure' | 'confirmation' | 'handoff' | 'status'>;

/** What a person wrote is not in it: that is never said in the voice of the assistant. */
export function spokenOf(response: Answer, place: 'chat' | 'telephone' = 'chat', own: OwnCurrencies = NONE): Spoken {
  const { text, ui, citations, locale, confirmation, status, disclosure } = response;
  const byPhone = place === 'telephone';
  if (status === 'with_person') return { parts: [voiceWords(byPhone ? 'passedOnCall' : 'passedOn', locale)], whole: false };
  const labels = choicesOf(ui, undefined, locale).filter(({ input }) => input.kind === 'ui_action' && input.actionId !== 'cancel' && input.actionId !== 'confirm').map(({ label }) => label);
  const known = new Set(labels.map((label) => label.replace(/\s+/gu, ' ').trim()));
  let written = text;
  for (const card of [...ui, ...(confirmation ? [confirmation.summary] : [])]) written = [written, linesLeft(card, written, known).join('\n')].filter((one) => one !== '').join('\n');
  const titles = [...new Set(citations.flatMap(({ kind, title }) => (kind === 'action_result' || title === undefined || title.trim() === '' ? [] : [title.trim()])))];
  const lines = [
    ...(disclosure?.show === true ? disclosure.text.split('\n') : []), ...written.split('\n'),
    ...(titles.length > 0 ? [`${voiceWords('source', locale)} ${titles.join('; ')}`] : []),
    ...(labels.length > 0 ? [`${voiceWords('youCanSay', locale)} ${labels.join('; ')}`] : []),
    ...(response.handoff?.signIn === undefined ? [] : [response.handoff.signIn]),
  ].map((line) => spokenLine(line, locale, byPhone ? 'linkCall' : 'link', own)).filter((line) => line !== '');
  const whole = status === 'needs_confirmation' || status === 'needs_input';
  return { parts: splitText(lines.join('\n'), MOST_AT_ONCE), whole };
}
