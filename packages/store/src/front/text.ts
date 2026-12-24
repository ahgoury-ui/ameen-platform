/**
 * Text as the backends see it. Keys and ids may contain any character, but PostgreSQL text cannot
 * hold a NUL. `encodeText` replaces it reversibly, and keeps both the order and the prefix relation
 * of the original, so every backend can sort and range-scan the encoded form.
 */
const NUL = '\u0000';
const ESCAPE = '\u0001';

export function encodeText(text: string): string {
  return text.replaceAll(ESCAPE, `${ESCAPE}\u0002`).replaceAll(NUL, `${ESCAPE}${ESCAPE}`);
}

export function decodeText(text: string): string {
  return text.replace(/\u0001([\u0001\u0002])/g, (_, code: string) => (code === ESCAPE ? NUL : ESCAPE));
}

/** Moves surrogates above the rest of the 16-bit range, so that code units compare like code points. */
function rank(unit: number): number {
  if (unit < 0xd800) return unit;
  return unit > 0xdfff ? unit - 0x800 : unit + 0x2000;
}

/** Code point order: the same as the byte order of UTF-8, which the databases use. */
export function compareText(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = a.charCodeAt(index) - b.charCodeAt(index);
    if (difference !== 0) return rank(a.charCodeAt(index)) - rank(b.charCodeAt(index));
  }
  return a.length - b.length;
}

/** After every name the store accepts: more of the last code point than fit in one. */
const LAST = '\u{10ffff}'.repeat(200);

/** The range of names with a prefix, for an index scan: `from <= name < until`. */
export const prefixRange = (prefix: string): readonly [from: string, until: string] => [prefix, prefixEnd(prefix) ?? LAST];

/** The first text after every text that starts with `prefix`; `undefined` when there is no such text. */
export function prefixEnd(prefix: string): string | undefined {
  const points = Array.from(prefix, (character) => character.codePointAt(0) as number);
  while (points.length > 0) {
    const last = points.pop() as number;
    if (last < 0x10ffff) return String.fromCodePoint(...points, last === 0xd7ff ? 0xe000 : last + 1);
  }
  return undefined;
}
