/**
 * Signs that stand above or below their line: a mark for a note, the power of a number, a unit. Put
 * on the line like the others, the mark behind "100" would make "1001" of it. They keep their form,
 * as a reader sees them, and stand apart from every figure.
 */
export type Stand = 'up' | 'down';

const FORMS: Readonly<Record<Stand, string>> = { up: '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾', down: '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎' };
const PLAIN = '0123456789+-=()';
const SHIFTED = '⁰¹²³⁴-⁹₀-₉';
const HAS_SHIFTED = new RegExp(`[${SHIFTED}]`, 'u');
const ENDS_SHIFTED = new RegExp(`[${SHIFTED}⁺-⁾₊-₎]$`, 'u');
const TOUCHES = new RegExp(`(?<=\\p{Nd})(?=[${SHIFTED}¼-¾⅐-⅞])|(?<=[${SHIFTED}])(?=\\p{Nd})`, 'gu');
const BESIDE = new RegExp(`\\p{Nd} ?[${SHIFTED}]|[${SHIFTED}]\\p{Nd}`, 'gu');
/** Behind these a raised figure is a part of the unit. */
const UNIT = /(?:^|[^\p{L}])(?:[kcdm]?m|ft|in|yd|م|كم|سم|مم|ملم)$/iu;

/** `text` with its figures in their raised or lowered form. */
export function shifted(text: string, stand: Stand): string {
  return [...text].map((sign) => {
    const code = sign.charCodeAt(0);
    const figure = code >= 0x660 && code <= 0x669 ? code - 0x660 : code >= 0x6f0 && code <= 0x6f9 ? code - 0x6f0 : PLAIN.indexOf(sign === '\u2212' ? '-' : sign);
    return figure < 0 ? sign : FORMS[stand][figure] as string;
  }).join('');
}

/** What is between a text and the raised signs behind it: nothing in `m²` and `5th`, a space in `card ¹`. */
export function before(text: string, raised: string, stand: Stand): '' | ' ' {
  if (text === '' || /\s$/u.test(text) || ENDS_SHIFTED.test(text)) return '';
  if (/\p{Nd}$/u.test(text)) return /^(?:st|nd|rd|th|er|e|re|ème|º|ª)$/iu.test(raised) ? '' : ' ';
  if (raised.length > 3) return ' ';
  return HAS_SHIFTED.test(raised) && stand === 'up' && !UNIT.test(text) ? ' ' : '';
}

/** A text that is put together of parts, some of which stand raised. Only its end is looked at, however long it is. */
export class Joined {
  #parts: string[] = [];
  #end = '';

  add(raw: string, stand?: Stand): void {
    const raised = stand === undefined || raw.trim() === '' ? raw : shifted(raw, stand);
    const part = stand === undefined || raw.trim() === '' ? raw : `${before(this.#end, raised.trim(), stand)}${raised}`;
    this.#parts.push(part);
    this.#end = `${this.#end}${part.slice(-16)}`.slice(-16);
  }

  /** All of it, and begins anew. */
  take(): string {
    const text = this.#parts.join('');
    [this.#parts, this.#end] = [[], ''];
    return text;
  }
}

/** Sets raised signs apart from the figures beside them, and says how often that was. */
export function apartFromFigures(text: string): { readonly text: string; readonly times: number } {
  if (!/[²³¹⁰-₎¼-¾⅐-⅞]/u.test(text)) return { text, times: 0 };
  return { text: text.replace(TOUCHES, ' '), times: (text.match(BESIDE) ?? []).length };
}

/** Whether a text holds a figure, marks for notes apart. */
const FIGURE = new RegExp(`(?![${SHIFTED}])\\p{N}`, 'u');
export const hasFigure = (text: string): boolean => FIGURE.test(text);
