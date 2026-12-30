/** One form for a number however it is written: digits of several scripts, separators, signs, percentages and magnitudes. */

/** `12,500.00`, `12500` and `-12500.0` are all `12500`. Text that is no number gives `undefined`. */
export function canonicalNumber(written: string): string | undefined {
  const plain = written.replace(/[,٬'\s\u00a0]/g, '').replace('٫', '.').replace(/^[-+−]/, '');
  if (!/^\d+(\.\d+)?$/.test(plain)) return undefined;
  const [whole = '0', fraction = ''] = plain.split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  // Walked from its end: a pattern would begin at every one of a long row of zeros.
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === '0') end -= 1;
  const rest = fraction.slice(0, end);
  return rest === '' ? digits : `${digits}.${rest}`;
}

/** A JSON number in the same form, without its sign: an amount that left an account is still that amount. */
export function canonicalOf(value: number): string | undefined {
  if (!Number.isFinite(value)) return undefined;
  return canonicalNumber(Math.abs(value).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }));
}

/** A canonical number divided by a hundred, exactly: what `2.5%` is as a share. */
export function hundredth(canonical: string): string {
  const [whole = '0', fraction = ''] = canonical.split('.');
  const padded = whole.padStart(3, '0');
  return canonicalNumber(`${padded.slice(0, -2)}.${padded.slice(-2)}${fraction}`) as string;
}

/** A canonical number times a power of ten, exactly: what `2.5 million` is. */
export function scaled(canonical: string, power: number): string {
  const [whole = '0', fraction = ''] = canonical.split('.');
  const padded = fraction.padEnd(power, '0');
  return canonicalNumber(`${whole}${padded.slice(0, power)}.${padded.slice(power)}0`) as string;
}

/** What a run of characters with a digit in it is: a number in one of the known forms, or an identifier, which is compared as it stands. */
export type Figure =
  | { readonly kind: 'identifier' }
  | { readonly kind: 'number'; readonly value: string; readonly negative: boolean; readonly percent: boolean; readonly ordinal: boolean; /** A word written onto the number: `250AED`. */ readonly unit?: string };

/** Digits, with thousands separated by commas or not at all, and a decimal point; then letters written onto them. */
const PLAIN = /^((?:\d{1,3}(?:[,٬]\d{3})+|\d+)(?:[.٫]\d+)?)([\p{L}\p{M}]*)$/u;
/** Letters written onto a number that multiply it. */
const MAGNITUDE: Readonly<Record<string, number>> = { k: 3, m: 6, mn: 6, mio: 6, b: 9, bn: 9 };
const IDENTIFIER: Figure = { kind: 'identifier' };

/**
 * Reads one run without spaces and without the punctuation around it. Only exact forms are numbers:
 * `250.5`, `12,500`, `-18,250.40`, `15%`, `25th`, `2M`, `250AED`. A leading zero, a mask, a second
 * separator or anything else unknown makes it an identifier.
 */
export function readFigure(core: string): Figure {
  const signed = /^[-+](?=[\d%٪])/u.test(core);
  let body = signed ? core.slice(1) : core;
  const percent = /^[%٪]\d|\d[%٪]$/u.test(body) && body.replace(/[^%٪]/gu, '').length === 1;
  if (percent) body = body.replace(/[%٪]/u, '');
  const [, digits = '', suffix = ''] = PLAIN.exec(body) ?? [];
  const value = canonicalNumber(digits);
  if (value === undefined || /^0\d/.test(digits)) return IDENTIFIER;
  const number = { kind: 'number', value, negative: signed && core.startsWith('-'), percent, ordinal: false } as const;
  const unit = suffix.toLowerCase();
  if (unit === '') return number;
  if (percent || /^x+$/.test(unit)) return IDENTIFIER;
  if (/^(?:st|nd|rd|th)$/.test(unit)) return signed || !/^\d+$/.test(digits) ? IDENTIFIER : { ...number, ordinal: true };
  const power = MAGNITUDE[unit];
  return power === undefined ? { ...number, unit } : { ...number, value: scaled(value, power) };
}
