/** Where in a file a passage stands. */
import type { DocumentPlace } from '@ameen/kernel';
import { clean, oneLine } from '../text/clean.js';

/** Excel allows 31 characters. */
export const MAX_NAME = 80;
const MAX_NUMBER = 1_000_000;
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_NUMBER;

export function isPlace(value: unknown): value is DocumentPlace {
  if (typeof value !== 'object' || value === null || Object.keys(value).some((key) => !['kind', 'number', 'to', 'name'].includes(key))) return false;
  const { kind, number, to, name } = value as Record<string, unknown>;
  if (!isNumber(number) || (kind !== 'page' && kind !== 'sheet' && kind !== 'slide')) return false;
  if (to !== undefined && (kind !== 'page' || !isNumber(to) || to <= number)) return false;
  return name === undefined || (kind === 'sheet' && typeof name === 'string' && name !== '' && name.length <= MAX_NAME && oneLine(clean(name).text) === name && clean(name).unseen === 0);
}
