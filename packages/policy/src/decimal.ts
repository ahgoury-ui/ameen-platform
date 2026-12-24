/**
 * Exact decimal numbers for quantities that must not be rounded. A value is a whole number of units
 * at a scale: 12.50 is 1250 at scale 2. Nothing here uses floating point.
 */

export interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

/** Up to 30 digits before the point and 12 after; no exponent, no sign other than a leading minus. */
const DECIMAL_PATTERN = /^-?(0|[1-9]\d{0,29})(\.\d{1,12})?$/;
const MAX_TEXT = 48;

/**
 * Reads a decimal from text, or from a number that the runtime prints as a plain decimal within the
 * same bounds. Anything else is `undefined`: a number with an exponent, one beyond the safe
 * integers, or one with more than 12 fraction digits (which is what binary rounding leaves behind,
 * as in 0.1 + 0.2).
 */
export function parseDecimal(value: unknown): Decimal | undefined {
  let text: string;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) text = String(value);
  else return undefined;
  if (text.length > MAX_TEXT || !DECIMAL_PATTERN.test(text)) return undefined;
  const point = text.indexOf('.');
  if (point < 0) return { units: BigInt(text), scale: 0 };
  const fraction = text.slice(point + 1);
  return { units: BigInt(text.slice(0, point) + fraction), scale: fraction.length };
}

function atScale(value: Decimal, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

export function compareDecimal(left: Decimal, right: Decimal): -1 | 0 | 1 {
  const scale = Math.max(left.scale, right.scale);
  const [a, b] = [atScale(left, scale), atScale(right, scale)];
  return a < b ? -1 : a > b ? 1 : 0;
}

export function addDecimal(left: Decimal, right: Decimal): Decimal {
  const scale = Math.max(left.scale, right.scale);
  return { units: atScale(left, scale) + atScale(right, scale), scale };
}

export const ZERO: Decimal = Object.freeze({ units: 0n, scale: 0 });

/** The plain text of a decimal, as `parseDecimal` reads it. */
export function formatDecimal(value: Decimal): string {
  const negative = value.units < 0n;
  const digits = (negative ? -value.units : value.units).toString().padStart(value.scale + 1, '0');
  const whole = digits.slice(0, digits.length - value.scale);
  const text = value.scale === 0 ? whole : `${whole}.${digits.slice(digits.length - value.scale)}`;
  return negative ? `-${text}` : text;
}
