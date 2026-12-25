/**
 * Field masking: what an action and its binding declare as hidden is hidden before a result leaves
 * the gateway. The unmasked result exists only between the executor and this step; it is never
 * returned, stored, logged or put into an error. Its digest goes into the receipt.
 */
import { canonicalJson, type CryptoRegistry, type JsonValue, type MaskRule } from '@ameen/kernel';
import { invalid, isRecord } from './common.js';
import { parsePointer, visitAt } from './pointer.js';

export const REDACTED = '[redacted]';
const MAX_RULES = 128;
const STRATEGIES: readonly MaskRule['strategy'][] = ['drop', 'redact', 'partial', 'hash'];

interface Compiled {
  readonly path: readonly string[];
  readonly strategy: MaskRule['strategy'];
  readonly keepLast: number;
}

export type Masks = readonly Compiled[];

/** Checks mask rules and prepares them. `validation_failed` for a rule that is not one: a result is never returned under rules that could not be read. */
export function compileMasks(rules: unknown): Masks {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw invalid('mask_invalid');
  return rules.map((rule: unknown) => {
    if (!isRecord(rule) || Object.keys(rule).some((key) => !['path', 'strategy', 'keepLast'].includes(key))) throw invalid('mask_invalid');
    const path = parsePointer(rule['path']);
    const strategy = rule['strategy'] as MaskRule['strategy'];
    const keepLast = rule['keepLast'] ?? 4;
    if (path.length === 0 || !STRATEGIES.includes(strategy)) throw invalid('mask_invalid');
    if (typeof keepLast !== 'number' || !Number.isInteger(keepLast) || keepLast < 1 || keepLast > 8) throw invalid('mask_invalid');
    return { path, strategy, keepLast };
  });
}

/** The last characters of a text or a number; anything too short to hide, or not a single value, is hidden whole. */
function partial(value: unknown, keepLast: number): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  const units = [...text];
  return units.length >= keepLast * 2 ? `****${units.slice(-keepLast).join('')}` : REDACTED;
}

/** A masked copy. The value passed in is not changed. */
export function applyMasks(crypto: CryptoRegistry, masks: Masks, value: JsonValue): JsonValue {
  const copy = structuredClone(value) as JsonValue;
  for (const mask of masks) {
    visitAt(copy, mask.path, (holder, key) => {
      const slot = holder as Record<string | number, unknown>;
      if (mask.strategy === 'drop') {
        if (Array.isArray(holder)) holder.splice(key as number, 1);
        else delete slot[key];
      } else if (mask.strategy === 'redact') slot[key] = REDACTED;
      else if (mask.strategy === 'partial') slot[key] = partial(slot[key], mask.keepLast);
      else slot[key] = crypto.formatDigest(crypto.hash('sha-256', canonicalJson(slot[key])));
    });
  }
  return copy;
}
