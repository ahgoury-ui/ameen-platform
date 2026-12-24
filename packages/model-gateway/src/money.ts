/** Prices and costs as exact decimals. No amount of money passes through floating point. */
import { addDecimal, formatDecimal, parseDecimal, type Decimal } from '@ameen/policy';
import type { ProviderUsage } from './providers/types.js';

/** Per million tokens, in the currency of the configuration, as decimal text such as `0.15`. */
export interface Price {
  readonly input: string;
  readonly output: string;
  /** For input the provider served from its own cache. The full input price when absent. */
  readonly cachedInput?: string;
}

/** Six places after the point per million tokens give at most twelve per token, which is what a decimal holds. */
export const PRICE_TEXT = /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/;
export const AMOUNT_TEXT = /^(0|[1-9]\d{0,17})(\.\d{1,12})?$/;

const MILLION_PLACES = 6;

function times(price: string, tokens: number): Decimal {
  const { units, scale } = parseDecimal(price) as Decimal;
  return { units: units * BigInt(tokens), scale: scale + MILLION_PLACES };
}

/** Without the zeros at its end, so that a text stays within what `parseDecimal` reads. */
function trimmed(value: Decimal): Decimal {
  let { units, scale } = value;
  while (scale > 0 && units % 10n === 0n) [units, scale] = [units / 10n, scale - 1];
  return { units, scale };
}

export function costOf(price: Price, usage: ProviderUsage): string {
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const parts = [times(price.input, usage.inputTokens - cached), times(price.cachedInput ?? price.input, cached), times(price.output, usage.outputTokens)];
  return formatDecimal(trimmed(parts.reduce(addDecimal)));
}

export const addAmounts = (left: string, right: string): string => formatDecimal(trimmed(addDecimal(parseDecimal(left) as Decimal, parseDecimal(right) as Decimal)));

/** `left - right`, never below zero. */
export function subtractAmounts(left: string, right: string): string {
  const { units, scale } = parseDecimal(right) as Decimal;
  const result = addDecimal(parseDecimal(left) as Decimal, { units: -units, scale });
  return result.units < 0n ? '0' : formatDecimal(trimmed(result));
}

/** A whole number of the currency's smallest unit, rounded up, so that a cost is never shown as less than it was. */
export function minorUnits(amount: string, digits: number): number {
  const { units, scale } = parseDecimal(amount) as Decimal;
  if (scale <= digits) return Number(units * 10n ** BigInt(digits - scale));
  const divisor = 10n ** BigInt(scale - digits);
  return Number((units + divisor - 1n) / divisor);
}
