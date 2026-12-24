/**
 * Makes different spellings of one character alike before anything is looked for: every Unicode
 * decimal digit, compatibility forms such as full-width, circled and mathematical ones, dashes,
 * spaces and apostrophes. Accents and invisible characters are dropped. Each position of the result knows where it came from.
 */
export interface Folded {
  readonly text: string;
  /** Where in the original the character at `index` begins. For the length of the result: the length of the original. */
  origin(index: number): number;
  /** Where in the original a find ends that ends before `index` here. A character that became several is taken whole. */
  end(index: number): number;
}

/** Longer than this a compatibility form is a phrase in one character, which nothing here looks for. */
const MAX_FORM = 4;
const ESCAPE = '%[2-7][0-9a-f]|\\\\u00[2-7][0-9a-f]|\\\\[nrt/]|&#(?:x[2-7][0-9a-f]|\\d{2,3});';
const PLAIN = /[^\x00-\x7f]/gu;
const ESCAPED = new RegExp(`[^\\x00-\\x7f]|${ESCAPE}`, 'giu');
const HAS_ESCAPE = new RegExp(ESCAPE, 'i');
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', '/': '/' };
const forms = new Map<string, string>();

/** All decimal digits stand in runs of ten that begin with zero. */
function digitOf(char: string): string {
  const code = char.codePointAt(0) as number;
  let value = 0;
  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - value - 1))) value += 1;
  return String(value);
}

function formOf(char: string): string {
  const known = forms.get(char);
  if (known !== undefined) return known;
  let form = '';
  const spelled = char.normalize('NFKD');
  for (const part of spelled.length > MAX_FORM ? char : spelled) {
    if (/[\p{M}\p{Cf}]/u.test(part)) continue;
    if (/\p{Nd}/u.test(part)) form += part <= '9' ? part : digitOf(part);
    else if (/[\p{Pd}\u2212]/u.test(part)) form += '-';
    else if (/\p{Zs}/u.test(part)) form += ' ';
    else form += /[\u2018\u2019\u02bc\u2032\u00b4]/u.test(part) ? "'" : part;
  }
  forms.set(char, form);
  return form;
}

/** A character code below 128 written as an escape, or the escape as it is when it stands for something else. */
function unescaped(escape: string): string {
  if (escape.startsWith('%')) return String.fromCharCode(parseInt(escape.slice(1), 16));
  if (escape.startsWith('\\')) return ESCAPES[escape.charAt(1)] ?? String.fromCharCode(parseInt(escape.slice(2), 16));
  const code = /^&#x/i.test(escape) ? parseInt(escape.slice(3), 16) : parseInt(escape.slice(2), 10);
  return code >= 32 && code < 128 ? String.fromCharCode(code) : escape;
}

/**
 * The ways to read a text: as it stands, and with one level of its escapes undone when it has any.
 * Both count, because a sign such as the percent in `5%612…` is not always the start of an escape.
 */
export const readings = (text: string): Folded[] => (HAS_ESCAPE.test(text) ? [fold(text), fold(text, ESCAPED)] : [fold(text)]);

export function fold(text: string, special: RegExp = PLAIN): Folded {
  const parts: string[] = [];
  const origins: number[] = [];
  let from = 0;
  const keep = (to: number): void => {
    if (to > from) parts.push(text.slice(from, to));
    for (let at = from; at < to; at += 1) origins.push(at);
  };
  for (const match of text.matchAll(special)) {
    keep(match.index);
    const [found] = match;
    const form = found.length > 2 || found.charCodeAt(0) < 128 ? unescaped(found) : formOf(found);
    parts.push(form);
    for (let n = 0; n < form.length; n += 1) origins.push(match.index);
    from = match.index + found.length;
  }
  if (from === 0) return { text, origin: (index) => index, end: (index) => index };
  keep(text.length);
  const origin = (index: number): number => origins[index] ?? text.length;
  const end = (index: number): number => {
    let after = index;
    while (after > 0 && after < origins.length && origins[after] === origins[index - 1]) after += 1;
    return origin(after);
  };
  return { text: parts.join(''), origin, end };
}
