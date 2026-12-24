/**
 * Makes different spellings of one character alike before anything is looked for: Arabic-Indic,
 * Persian and full-width digits, full-width signs, dashes of every kind, and the invisible
 * characters that can be put between digits. The length never changes, so a position in the folded
 * text is a position in the text itself.
 */
const FOLDED = /[\u00a0\u00ad\u0660-\u0669\u06f0-\u06f9\u2000-\u200f\u2010-\u2015\u202a-\u202f\u205f-\u2064\u2212\u3000\ufe63\ufeff\uff01-\uff5e]/g;

function foldOne(char: string): string {
  const code = char.charCodeAt(0);
  if (code >= 0x660 && code <= 0x669) return String.fromCharCode(code - 0x660 + 48);
  if (code >= 0x6f0 && code <= 0x6f9) return String.fromCharCode(code - 0x6f0 + 48);
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0);
  if ((code >= 0x2010 && code <= 0x2015) || code === 0x2212 || code === 0xfe63) return '-';
  return ' ';
}

export const fold = (text: string): string => text.replace(FOLDED, foldOne);
