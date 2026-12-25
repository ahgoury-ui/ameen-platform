/**
 * The invariant of masking and mapping together, checked over generated cases: a value at a place
 * that a mask rule names, in the system's answer or in the mapped result, never reaches anything
 * the gateway returns or keeps, by any mapping; no rule moves what another rule or the mapping
 * points at; a value is masked once; and every other value lands where the mapping says.
 *
 * Each case is a generated answer, mask rules of all four kinds (on list positions, on parents, with
 * wildcards, on the action and on the binding) and a mapping (copies of values, lists and objects,
 * templates with several pointers). What must come out is worked out here from the rules alone, by
 * code that shares nothing with the gateway's, and compared with what did. The generator is seeded:
 * the same cases every run.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, cryptoRegistry, type ActionOutcome, type JsonObject, type JsonValue, type MaskRule } from '@ameen/kernel';
import { REDACTED } from '../src/index.js';
import { LOOKUP, LOOKUP_BINDING, bench, everythingKept, reply } from './fakes.js';

type Path = readonly string[];
type Rule = { readonly to: string; readonly from?: string; readonly template?: string };
interface Case {
  readonly answer: JsonObject;
  readonly actionMasks: MaskRule[];
  readonly bindingMasks: MaskRule[];
  readonly mapping: Rule[];
}

/** A small seeded generator (mulberry32): no randomness of the runtime is used. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pointer = (path: Path): string => path.map((token) => `/${token}`).join('');
const STRENGTH = { partial: 0, hash: 1, redact: 2, drop: 3 } as const;
/** How many characters of a value a rule that keeps an end leaves to be seen: none when the value is too short for it, or not a single value. */
const kept = (value: JsonValue, keepLast: number): number => (typeof value === 'string' && value.length >= keepLast * 2 ? keepLast : 0);

function generate(random: () => number): Case {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const upTo = (n: number): number => 1 + Math.floor(random() * n);
  let leaves = 0;
  // Every single value is different from every other and long enough that keeping its end does not show it whole.
  const leaf = (): string => `v${(leaves += 1)}q${String(Math.floor(random() * 1e9)).padStart(9, '0')}`;
  const node = (depth: number): JsonValue => {
    const kind = depth >= 3 ? 0 : random();
    if (kind < 0.45) return leaf();
    if (kind < 0.75) return Array.from({ length: upTo(4) }, () => node(depth + 1));
    return Object.fromEntries(['a', 'b', 'c', 'x'].slice(0, upTo(4)).map((key) => [key, node(depth + 1)]));
  };
  const answer = Object.fromEntries(['a', 'b', 'c', 'd'].slice(0, 1 + upTo(3)).map((key) => [key, node(1)])) as JsonObject;
  const places: { path: Path; leaf: boolean }[] = [];
  const walk = (value: JsonValue, path: Path): void => {
    if (path.length > 0) places.push({ path, leaf: typeof value === 'string' });
    if (Array.isArray(value)) value.forEach((item, index) => walk(item, [...path, String(index)]));
    else if (typeof value === 'object' && value !== null) for (const [key, item] of Object.entries(value)) walk(item as JsonValue, [...path, key]);
  };
  walk(answer, []);
  const leafPlaces = places.filter((place) => place.leaf);

  const mapping: Rule[] = [];
  const sources: Path[] = [];
  if (random() < 0.8) {
    for (let index = 0, count = upTo(4); index < count; index += 1) {
      const to = `/t${index}`;
      if (random() < 0.3) {
        mapping.push({ to, template: Array.from({ length: upTo(3) }, () => `{{${pointer(pick(leafPlaces).path)}}}`).join(' and ') });
        sources.push([]);
      } else {
        const source = random() < 0.05 ? [] : pick(places).path;
        mapping.push({ to, from: pointer(source) });
        sources.push(source);
      }
    }
  }
  const wild = (path: Path): Path => (random() < 0.3 && path.length > 0 ? path.map((token, index) => (index === Math.floor(random() * path.length) ? '*' : token)) : path);
  const maskPath = (): Path => {
    if (mapping.length === 0 || random() < 0.5) return wild(pick(places).path);
    // A place in the mapped result: a target, or something below it as it lies below the target's source.
    const index = Math.floor(random() * mapping.length);
    const below = places.filter((place) => place.path.length > (sources[index] as Path).length && (sources[index] as Path).every((token, at) => token === place.path[at]));
    const rest = mapping[index]?.from !== undefined && below.length > 0 && random() < 0.6 ? pick(below).path.slice((sources[index] as Path).length) : [];
    const path = [`t${index}`, ...rest];
    return random() < 0.25 ? wild(path) : path;
  };
  const masks = Array.from({ length: upTo(4) }, (): MaskRule => ({ path: pointer(maskPath()), strategy: pick(['drop', 'redact', 'partial', 'partial', 'hash'] as const), keepLast: pick([2, 4, 6, 7]) }));
  const cut = Math.floor(random() * (masks.length + 1));
  return { answer, actionMasks: masks.slice(0, cut), bindingMasks: masks.slice(cut), mapping };
}

/** What must come out, from the rules alone. `secrets` collects every single value that a rule hides. */
function expected(made: Case, secrets: Set<string>): JsonValue {
  const rules = [...made.actionMasks, ...made.bindingMasks].map((rule) => ({ ...rule, tokens: rule.path.slice(1).split('/') }));
  const naming = (path: Path | undefined): typeof rules => (path === undefined ? [] : rules.filter((rule) => rule.tokens.length === path.length && rule.tokens.every((token, index) => token === '*' || token === path[index])));
  /** The rule that hides most of this value: by kind, and between two that keep an end, the one that shows fewer characters of it. */
  const strongest = (found: typeof rules, value: JsonValue): MaskRule | undefined =>
    found.reduce<MaskRule | undefined>((best, rule) => {
      if (!best || STRENGTH[rule.strategy] > STRENGTH[best.strategy]) return rule;
      return rule.strategy === 'partial' && best.strategy === 'partial' && kept(value, rule.keepLast ?? 4) < kept(value, best.keepLast ?? 4) ? rule : best;
    }, undefined);
  const hide = (value: JsonValue): void => {
    if (typeof value === 'string') secrets.add(value);
    else if (Array.isArray(value)) value.forEach(hide);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach((item) => hide(item as JsonValue));
  };
  const GONE = Symbol('gone');
  const shown = (rule: MaskRule, value: JsonValue): JsonValue | typeof GONE => {
    if (rule.strategy === 'drop') return GONE;
    if (rule.strategy === 'redact') return REDACTED;
    if (rule.strategy === 'hash') return cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', canonicalJson(value)));
    const shows = kept(value, rule.keepLast ?? 4);
    return shows > 0 ? `****${(value as string).slice(-shows)}` : REDACTED;
  };
  /** A value with its place in the answer and, when it was mapped, its place in the mapped result. */
  const out = (value: JsonValue, raw: Path, mapped: Path | undefined): JsonValue | typeof GONE => {
    const rule = strongest([...naming(raw), ...naming(mapped)], value);
    if (rule) return hide(value), shown(rule, value);
    const below = (key: string, item: JsonValue): JsonValue | typeof GONE => out(item, [...raw, key], mapped && [...mapped, key]);
    if (Array.isArray(value)) return value.map((item, index) => below(String(index), item)).filter((item) => item !== GONE) as JsonValue;
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, below(key, item as JsonValue)] as const).filter(([, item]) => item !== GONE)) as JsonValue;
    return value;
  };
  const at = (path: Path): JsonValue => path.reduce<JsonValue>((value, token) => (value as Record<string, JsonValue>)[token] as JsonValue, made.answer);
  /** A value the mapping reads at a place: nothing when the place lies inside something hidden in the answer. */
  const read = (path: Path, mapped: Path | undefined): JsonValue | typeof GONE => {
    for (let length = 1; length < path.length; length += 1) if (naming(path.slice(0, length)).length > 0) return hide(at(path)), GONE;
    return out(at(path), path, mapped);
  };
  if (made.mapping.length === 0) return out(made.answer, [], undefined) as JsonValue;
  const result: Record<string, JsonValue> = {};
  for (const [index, rule] of made.mapping.entries()) {
    const target = [`t${index}`];
    let value: JsonValue | typeof GONE;
    if (rule.from !== undefined) value = read(rule.from === '' ? [] : rule.from.slice(1).split('/'), target);
    else {
      const parts = (rule.template as string).split(' and ').map((part) => read(part.slice(3, -2).split('/'), undefined));
      const text = parts.includes(GONE) ? GONE : parts.join(' and ');
      const over = text === GONE ? undefined : strongest(naming(target), text as string);
      value = text === GONE ? GONE : over ? shown(over, text as string) : text;
    }
    if (value !== GONE) result[`t${index}`] = value;
  }
  return result;
}

test('over generated answers, masks and mappings: nothing hidden gets out, and everything else lands where the mapping says', async () => {
  const random = seeded(20261225);
  const seen = { executed: 0, refused: 0, mapped: 0, hiding: 0, moved: 0 };
  for (let round = 0; round < 400; round += 1) {
    const made = generate(random);
    const about = JSON.stringify(made);
    const secrets = new Set<string>();
    const want = expected(made, secrets);
    const world = bench();
    await world.installConnector();
    world.packs.actions.set(LOOKUP.id, { ...LOOKUP, resultMasking: made.actionMasks });
    world.system.instead = () => reply(200, made.answer);
    let outcome: ActionOutcome | undefined;
    try {
      await world.installBinding({ ...LOOKUP_BINDING, resultMapping: made.mapping, settings: { resultMasking: made.bindingMasks as unknown as JsonValue } });
      outcome = await world.request();
    } catch (error) {
      // A proposal is refused only for a mapping that would carry a hidden value past its rule.
      assert.equal((error as { code?: string }).code, 'validation_failed', about);
    }
    // Whatever happened: nothing the gateway returned or kept holds a value that a rule hides.
    const kept = everythingKept(world, [outcome]);
    for (const secret of secrets) assert.equal(kept.includes(secret), false, `${secret} got out: ${about}`);
    if (outcome?.status !== 'executed') {
      if (outcome) assert.equal(outcome.status === 'failed' && outcome.error.code, 'binding_missing', about);
      seen.refused += 1;
      continue;
    }
    assert.deepEqual(outcome.result, want, about);
    seen.executed += 1;
    if (made.mapping.length > 0) seen.mapped += 1;
    if (secrets.size > 0) seen.hiding += 1;
    if (made.mapping.length > 0 && secrets.size > 0) seen.moved += 1;
  }
  // The cases must have been worth running: most carried out, most with a mapping, most with something to hide.
  assert.ok(seen.executed >= 300 && seen.mapped >= 200 && seen.hiding >= 250 && seen.moved >= 180 && seen.refused >= 30, JSON.stringify(seen));
});
