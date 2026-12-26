/** Writes a number of a sheet as the sheet shows it. What it cannot be sure of it writes plainly, and never as something else. */

const BUILT_IN: Readonly<Record<number, string>> = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: 'General', 12: 'General', 13: 'General', 18: 'h:mm', 19: 'h:mm', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss', 48: 'General', 49: '@',
  37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)', 41: '#,##0', 42: '#,##0', 43: '#,##0.00', 44: '#,##0.00',
};
/** The formats a file names by number only. Those of dates differ from one country to the next, and all are written the same way here. */
export const builtIn = (id: number): string => BUILT_IN[id] ?? ((id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58) ? 'yyyy-mm-dd' : 'General');

interface Section {
  /** What stands before the digits and behind them, as it is shown. */
  readonly before: string;
  readonly behind: string;
  /** Signs that stand for digits, dates and times: `#0?.,%` or letters. */
  readonly pattern: string;
  /** Its condition is one of its own and not of its place. */
  readonly condition: boolean;
  readonly elapsed: boolean;
  /** Its letters have a colour of their own. */
  readonly colour: string;
  /** Digits with something between them, as `000-000`: each sign as it stands. */
  readonly mask: readonly string[] | undefined;
}

/** One of up to four parts of a format: for numbers above zero, below it, zero, and texts. */
function sectionOf(raw: string): Section {
  let [before, behind, pattern, condition, elapsed, colour, inner] = ['', '', '', false, false, '', false];
  const mask: string[] = [];
  const literal = (text: string): void => {
    if (pattern === '') before += text;
    else behind += text;
    mask.push(`'${text}`);
  };
  for (const [part] of raw.matchAll(/"[^"]*"|\\[^]|_[^]|\*[^]|\[[^\]]*\]|General|AM\/PM|A\/P|E[+-]|[^]/giu)) {
    const sign = part[0] as string;
    if (sign === '"') literal(part.slice(1, part.endsWith('"') && part.length > 1 ? -1 : undefined));
    else if (sign === '\\') literal(part.slice(1));
    else if (sign === '_') literal(' ');
    else if (sign === '*') continue;
    else if (sign === '[' && part.length > 1) {
      const [, money] = /^\[\$([^-\]]*)/.exec(part) ?? [];
      if (money !== undefined) literal(money);
      else if (/^\[(?:h+|m+|s+)\]$/i.test(part)) [elapsed, pattern] = [true, pattern + part[1]];
      else if (/^\[[<>=]/.test(part)) condition = true;
      else if (/^\[(?:black|blue|cyan|green|magenta|red|white|yellow|colou?r\s*\d+)\]$/i.test(part)) colour = part.toLowerCase();
    } else if (/^(?:General|AM\/PM|A\/P|E[+-])$/i.test(part) || /[#0?.,%@ymdhsgbe/]/i.test(sign)) {
      pattern += part;
      // What stands between two digits or two parts of a date is not shown for itself.
      if (/[#0?.]/.test(sign)) {
        inner ||= behind !== '';
        behind = '';
      }
      mask.push(part);
    } else literal(part);
  }
  return { before, behind, pattern, condition, elapsed, colour, mask: inner && /^[#0?]+$/.test(pattern) ? mask : undefined };
}

/** Parts of a format, apart from the signs `;` within quotes. */
const sectionsOf = (format: string): Section[] => (format.match(/(?:"[^"]*"|\\[^]|\[[^\]]*\]|[^;"\\[]|["\\[])+|;/gu) ?? ['']).reduce<string[]>((parts, part) => (part === ';' ? [...parts, ''] : [...parts.slice(0, -1), part]), ['']).slice(0, 4).map(sectionOf);

const plain = (value: number): string => String(Number(value.toPrecision(15)));
const two = (value: number): string => String(value).padStart(2, '0');

interface Written {
  readonly text: string;
  /** The sheet shows less than is told here, or something else. */
  readonly doubt?: boolean;
}

/** The time of a day, or how long something takes. */
function timed(seconds: number, serial: number, { pattern, elapsed }: Section): Written {
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const long = `${hours}:${two(minutes)}${/s/i.test(pattern) ? `:${two(rest)}` : ''}`;
  if (elapsed) return { text: long };
  // Hours that `mm:ss` leaves out, and days that `h:mm` does, are missing in what the sheet shows.
  if (!/h/i.test(pattern)) return hours > 0 ? { text: `${hours}:${two(minutes)}:${two(rest)}`, doubt: true } : { text: `${two(minutes)}:${two(rest)}` };
  return serial >= 1 ? { text: long, doubt: true } : { text: `${two(hours)}${long.slice(String(hours).length)}` };
}

/** A day of the calendar and a time of day. Dates are written year first, because 3/4 is one day here and another there. */
function dated(serial: number, section: Section, from1904: boolean): Written | undefined {
  const pattern = section.pattern.replace(/AM\/PM|A\/P/gi, '');
  const seconds = Math.round(serial * 86_400);
  const [year, day] = [/y/i.test(pattern), /d/i.test(pattern)];
  const month = /m{3}/i.test(pattern) || !/[hs]/i.test(pattern);
  if (serial < 0) return undefined;
  if (section.elapsed || !(year || day || month)) return timed(seconds, serial, section);
  // Excel knows a 29th of February 1900, which there was not.
  const days = Math.floor(seconds / 86_400) + (from1904 ? 1462 : serial < 60 ? 1 : 0);
  const at = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000 + (seconds % 86_400) * 1000);
  if (!(at.getUTCFullYear() <= 9999)) return undefined;
  const [date, time] = at.toISOString().split('T') as [string, string];
  const hours = /[hs]/i.test(pattern) ? ` ${time.slice(0, /s/i.test(pattern) ? 8 : 5)}` : '';
  // "March 2026" is no day of it, and a day without its year is one of any year.
  const most = day || hours !== '' ? 10 : /m/i.test(pattern) ? 7 : 4;
  return { text: `${date.slice(0, most)}${hours}`, ...(year ? {} : { doubt: true }) };
}

/** Digits in a pattern of their own, `000-000-0000`, filled from the last to the first. */
function masked(value: number, mask: readonly string[]): string {
  const signs = [...String(Math.round(value))];
  const first = mask.findIndex((sign) => !sign.startsWith("'"));
  const zero = mask.indexOf('0');
  const out: string[] = [];
  for (let at = mask.length - 1; at >= 0; at -= 1) {
    const sign = mask[at] as string;
    if (sign.startsWith("'")) out.push(at > first && signs.length === 0 && !(zero >= 0 && zero < at) ? '' : sign.slice(1));
    else if (at === first) out.push(signs.length > 0 ? signs.splice(0).join('') : sign === '0' ? '0' : '');
    else out.push(signs.pop() ?? (sign === '0' ? '0' : ''));
  }
  return out.reverse().join('').trim();
}

function digits(value: number, pattern: string): string {
  const [whole = '', part = ''] = pattern.split('.');
  const percent = (pattern.match(/%/g) ?? []).length;
  // A comma behind the last digit makes thousands of ones.
  const thousands = (/,*$/.exec(whole.replace(/%/g, ''))?.[0].length ?? 0) + (/,+$/.exec(part.replace(/%/g, ''))?.[0].length ?? 0);
  const places = Math.min(15, (part.match(/[0#?]/g) ?? []).length);
  const least = (part.match(/[0?]/g) ?? []).length;
  const scaled = Number((value * 100 ** percent / 1000 ** thousands).toPrecision(15));
  if (scaled >= 1e15) return plain(scaled);
  const [ones = '0', tenths = ''] = Number(`${Math.round(Number(`${scaled}e${places}`))}e-${places}`).toFixed(places).split('.');
  const kept = tenths.slice(0, Math.max(least, tenths.replace(/0+$/, '').length));
  const wide = ones.padStart(Math.min(20, (whole.match(/0/g) ?? []).length), '0');
  return `${/[#0?],+[#0?]/.test(whole) ? wide.replace(/\B(?=(?:\d{3})+$)/g, ',') : wide}${kept === '' ? '' : `.${kept}`}${'%'.repeat(percent)}`;
}

/** Formats that were taken apart. A sheet has few. */
export class Formats {
  /** Whether the last number is told otherwise than the sheet shows it. */
  doubt = false;
  readonly #known = new Map<string, readonly Section[]>();

  constructor(private readonly from1904: boolean) {}

  #sections(format: string): readonly Section[] {
    const found = this.#known.get(format) ?? sectionsOf(format.slice(0, 1000));
    this.#known.set(format, found);
    return found;
  }

  /** `''`: the sheet shows nothing. */
  number(value: number, format: string): string {
    this.doubt = false;
    const sections = this.#sections(format);
    if (sections.some(({ condition }) => condition)) {
      // The number is right, but what the sheet writes beside it is missing.
      this.doubt = sections.some(({ before, behind, pattern }) => /%|,$/.test(pattern) || /[^\s\d.,()-]/u.test(before + behind));
      return plain(value);
    }
    const numbers = sections.slice(0, 3);
    const below = value < 0 && numbers.length > 1;
    const section = (value === 0 && numbers.length > 2 ? numbers[2] : below ? numbers[1] : numbers[0]) as Section;
    const { before, behind, pattern, mask } = section;
    // Letters in the colour of the sheet show nothing.
    if (section.colour === '[white]') return '';
    // Where only the colour says that it is below zero, the sign says it here.
    const [positive] = numbers;
    const reddened = below && section.colour !== '' && section.colour !== positive?.colour && before.trim() === positive?.before.trim() && behind.trim() === positive.behind.trim();
    const sign = value < 0 && (!below || reddened) ? '-' : '';
    const shown = (text: string): string => `${sign}${before}${text}${behind}`.trim();
    if (/^General$/i.test(pattern) || pattern === '@') return shown(plain(Math.abs(value)));
    if (/[ymdhs]/i.test(pattern.replace(/AM\/PM|A\/P|General/gi, ''))) {
      const told = dated(value, section, this.from1904) ?? { text: plain(value), doubt: true };
      this.doubt = told.doubt === true;
      return told.text;
    }
    if (!/[#0?]/.test(pattern)) return `${before}${behind}`.trim();
    if (mask) return `${sign}${masked(Math.abs(value), mask)}`;
    // Powers of ten and fractions.
    if (/[e/]/i.test(pattern)) return plain(value);
    return shown(digits(Math.abs(value), pattern));
  }

  text(value: string, format: string): string {
    const section = this.#sections(format)[3];
    if (!section) return value;
    return section.pattern.includes('@') ? `${section.before}${value}${section.behind}` : `${section.before}${section.behind}`;
  }
}
