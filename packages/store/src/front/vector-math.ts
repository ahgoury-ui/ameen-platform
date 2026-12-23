import { invalid } from './checks.js';

/** The longest vector pgvector stores; the same limit everywhere, so data can move between adapters. */
const MAX_DIMENSION = 16_000;

/**
 * Scales a vector to length 1. Only the direction matters to cosine similarity, and with unit
 * vectors every backend can compute it as a dot product that neither overflows nor underflows
 * in single precision, whatever the size of the numbers given.
 */
export function toUnitVector(values: readonly number[]): Float32Array {
  if (!Array.isArray(values) || values.length === 0 || values.length > MAX_DIMENSION) throw invalid(`a vector must have 1 to ${MAX_DIMENSION} numbers`);
  let largest = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value: unknown = values[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid('a vector may hold only finite numbers');
    largest = Math.max(largest, Math.abs(value));
  }
  if (largest === 0) throw invalid('a vector of zeros has no direction to compare');
  let sum = 0;
  for (const value of values) sum += (value / largest) ** 2;
  const length = Math.sqrt(sum);
  return Float32Array.from(values, (value) => value / largest / length);
}

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += (a[index] as number) * (b[index] as number);
  return sum;
}
