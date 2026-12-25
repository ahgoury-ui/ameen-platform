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

/** When two rules name the same place, the one that hides more decides. */
const STRENGTH: Readonly<Record<MaskRule['strategy'], number>> = { partial: 0, hash: 1, redact: 2, drop: 3 };

type Holder = Record<string | number, unknown> | unknown[];

/**
 * A masked copy. The value passed in is not changed. Every rule names a place in the result as it
 * was received: all places are found first, then every new value is worked out from what was
 * there, and only then is anything written or removed. A rule can therefore not move what another
 * rule points at, in whatever order they are written.
 */
export function applyMasks(crypto: CryptoRegistry, masks: Masks, value: JsonValue): JsonValue {
  const copy = structuredClone(value) as JsonValue;
  const places = new Map<Holder, Map<string | number, Compiled>>();
  for (const mask of masks) {
    visitAt(copy, mask.path, (holder, key) => {
      const keys = places.get(holder) ?? new Map<string | number, Compiled>();
      const other = keys.get(key);
      if (!other || STRENGTH[mask.strategy] > STRENGTH[other.strategy]) keys.set(key, mask);
      places.set(holder, keys);
    });
  }
  const writes: (() => void)[] = [];
  const removals: (() => void)[] = [];
  for (const [holder, keys] of places) {
    const slot = holder as Record<string | number, unknown>;
    // Items of a list are removed from its end, so that none moves before its turn.
    const dropped = [...keys].filter(([, mask]) => mask.strategy === 'drop').map(([key]) => key);
    if (Array.isArray(holder)) for (const key of (dropped as number[]).sort((a, b) => b - a)) removals.push(() => holder.splice(key, 1));
    else for (const key of dropped) removals.push(() => delete slot[key]);
    for (const [key, mask] of keys) {
      if (mask.strategy === 'drop') continue;
      const masked = mask.strategy === 'redact' ? REDACTED : mask.strategy === 'partial' ? partial(slot[key], mask.keepLast) : crypto.formatDigest(crypto.hash('sha-256', canonicalJson(slot[key])));
      writes.push(() => (slot[key] = masked));
    }
  }
  for (const write of writes) write();
  for (const remove of removals) remove();
  return copy;
}
