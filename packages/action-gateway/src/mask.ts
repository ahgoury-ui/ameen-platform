/**
 * Field masking: what an action and its binding declare as hidden is hidden before a result leaves
 * the gateway. The unmasked result exists only between the executor and this step; it is never
 * returned, stored, logged or put into an error. Its digest goes into the receipt.
 *
 * Masking is done in two steps so that it holds together with a result mapping. `mark` puts a
 * `Hidden` in every place a rule names and removes nothing: every other value stays where it was,
 * so a later rule, or a mapping, that names a place finds what was there when the answer came.
 * `reveal` then writes out what may be seen and takes away what was dropped. Between the two a
 * mapping can copy a `Hidden` to another place, where it stays hidden, and nothing can read into
 * one. A value is masked once, by the strongest rule that named it before or after the mapping.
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

/** The characters of a value that `partial` would leave to be seen: its last ones, or none when it is too short to hide or not a single value. */
function keptOf(value: unknown, keepLast: number): readonly string[] {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  const units = [...text];
  return units.length >= keepLast * 2 ? units.slice(-keepLast) : [];
}

function partial(value: unknown, keepLast: number): string {
  const kept = keptOf(value, keepLast);
  return kept.length > 0 ? `****${kept.join('')}` : REDACTED;
}

const STRENGTH: Readonly<Record<MaskRule['strategy'], number>> = { partial: 0, hash: 1, redact: 2, drop: 3 };

/**
 * Whether a rule hides more of this value than another: by its kind first, and between two rules
 * that keep an end, the one that leaves fewer characters of this value to be seen. So of an
 * action's rule and a binding's on one value the stricter decides, whichever is written first.
 */
function hidesMore(rule: Compiled, other: Compiled, raw: unknown): boolean {
  if (rule.strategy !== other.strategy) return STRENGTH[rule.strategy] > STRENGTH[other.strategy];
  return rule.strategy === 'partial' && keptOf(raw, rule.keepLast).length < keptOf(raw, other.keepLast).length;
}

/**
 * A value that a rule hides, standing in the place of that value. What it hides is in private
 * fields: a copy made by any means other than passing the object itself on comes out empty, and it
 * has no members a pointer could follow.
 */
export class Hidden {
  readonly #raw: JsonValue;
  readonly #rule: Compiled;
  readonly #crypto: CryptoRegistry;

  constructor(raw: JsonValue, rule: Compiled, crypto: CryptoRegistry) {
    this.#raw = raw;
    this.#rule = rule;
    this.#crypto = crypto;
  }

  /** This, or the same value under the other rule when that one hides more. Never a mask of a mask. */
  under(rule: Compiled): Hidden {
    return hidesMore(rule, this.#rule, this.#raw) ? new Hidden(this.#raw, rule, this.#crypto) : this;
  }

  /** What may be seen in its place, or `undefined` when the place is to go altogether. */
  shown(): JsonValue | undefined {
    const { strategy, keepLast } = this.#rule;
    if (strategy === 'drop') return undefined;
    if (strategy === 'redact') return REDACTED;
    return strategy === 'partial' ? partial(this.#raw, keepLast) : this.#crypto.formatDigest(this.#crypto.hash('sha-256', canonicalJson(this.#raw)));
  }

  /** For a rule that hides something this is a part of. */
  static rawOf(value: unknown): JsonValue {
    if (value instanceof Hidden) return value.#raw;
    if (Array.isArray(value)) return value.map((item) => Hidden.rawOf(item));
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, Hidden.rawOf(item)]));
    return value as JsonValue;
  }
}

/** A copy of a tree that shares no list and no object with it. A `Hidden` is passed on as it is. */
export function copyTree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyTree);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyTree(item)]));
  return value;
}

type Holder = Record<string | number, unknown> | unknown[];

/**
 * A copy of the tree with a `Hidden` in every place a rule names. Nothing is removed and nothing
 * moves: all places are found before any is written, so no rule changes what another points at, in
 * whatever order they are written. A place that is hidden already stays hidden once, under the
 * stronger of its rules; a rule that names a place inside a hidden one has nothing left to do.
 */
export function mark(crypto: CryptoRegistry, masks: Masks, tree: unknown): unknown {
  const copy = copyTree(tree);
  const places = new Map<Holder, Map<string | number, Compiled>>();
  for (const mask of masks) {
    visitAt(copy, mask.path, (holder, key) => {
      const keys = places.get(holder) ?? new Map<string | number, Compiled>();
      const other = keys.get(key);
      if (!other || hidesMore(mask, other, Hidden.rawOf((holder as Record<string | number, unknown>)[key]))) keys.set(key, mask);
      places.set(holder, keys);
    });
  }
  const writes: (() => void)[] = [];
  for (const [holder, keys] of places) {
    const slot = holder as Record<string | number, unknown>;
    for (const [key, mask] of keys) {
      const there = slot[key];
      const hidden = there instanceof Hidden ? there.under(mask) : new Hidden(Hidden.rawOf(there), mask, crypto);
      writes.push(() => (slot[key] = hidden));
    }
  }
  for (const write of writes) write();
  return copy;
}

const GONE = Symbol('gone');

function revealed(value: unknown): unknown {
  if (value instanceof Hidden) return value.shown() ?? GONE;
  if (Array.isArray(value)) return value.map(revealed).filter((item) => item !== GONE);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revealed(item)] as const).filter(([, item]) => item !== GONE));
  return value;
}

/** The tree as it may leave: every `Hidden` replaced by what may be seen of it, every dropped place gone. */
export function reveal(tree: unknown): JsonValue {
  const result = revealed(tree);
  return result === GONE ? null : (result as JsonValue);
}

/** A masked copy. The value passed in is not changed. */
export function applyMasks(crypto: CryptoRegistry, masks: Masks, value: JsonValue): JsonValue {
  return reveal(mark(crypto, masks, value));
}
