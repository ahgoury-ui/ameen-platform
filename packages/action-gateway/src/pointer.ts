/**
 * JSON pointers (RFC 6901) over plain JSON values. Reading follows own properties only, so a
 * pointer can never reach a prototype. One addition for masking: a whole token `*` stands for
 * every member of an object and every item of an array.
 */
import type { JsonValue } from '@ameen/kernel';
import { invalid, isRecord } from './common.js';

const MAX_TOKENS = 16;
const MAX_POINTER_CHARS = 512;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
/** Whether a name can be no key here: every object has it, or it changes what an object is. */
export const isForbiddenKey = (name: string): boolean => FORBIDDEN_KEYS.has(name);

/** The tokens of a pointer. `''` is the whole value. `validation_failed` for anything that is not a pointer. */
export function parsePointer(pointer: unknown): readonly string[] {
  if (typeof pointer !== 'string' || pointer.length > MAX_POINTER_CHARS || (pointer !== '' && !pointer.startsWith('/'))) throw invalid('pointer_invalid');
  if (pointer === '') return [];
  const tokens = pointer.slice(1).split('/');
  if (tokens.length > MAX_TOKENS) throw invalid('pointer_invalid');
  return tokens.map((token) => {
    if (/~(?![01])/.test(token)) throw invalid('pointer_invalid');
    const text = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (FORBIDDEN_KEYS.has(text)) throw invalid('pointer_invalid');
    return text;
  });
}

const isIndex = (token: string): boolean => /^(0|[1-9]\d{0,8})$/.test(token);

function child(value: unknown, token: string): unknown {
  if (Array.isArray(value)) return isIndex(token) ? (value as unknown[])[Number(token)] : undefined;
  return isRecord(value) && Object.hasOwn(value, token) ? value[token] : undefined;
}

/** The value at the pointer, or `undefined` when nothing is there. */
export function getAt(root: JsonValue, tokens: readonly string[]): JsonValue | undefined {
  let current: unknown = root;
  for (const token of tokens) {
    current = child(current, token);
    if (current === undefined) return undefined;
  }
  return current as JsonValue;
}

type Tree = Record<string, unknown> | unknown[];

/**
 * Writes into a tree that is being built: objects are created on the way, arrays only where they
 * exist. `validation_failed` when the path runs through a value that cannot hold a member.
 */
export function setAt(root: Record<string, unknown>, tokens: readonly string[], value: JsonValue): void {
  if (tokens.length === 0) throw invalid('pointer_targets_root');
  let current: Tree = root;
  for (const [index, token] of tokens.entries()) {
    const last = index === tokens.length - 1;
    if (Array.isArray(current)) {
      const at = token === '-' ? current.length : isIndex(token) ? Number(token) : -1;
      if (at < 0 || at > current.length) throw invalid('pointer_unreachable');
      if (last) current[at] = value;
      else current = step(current[at], () => (current as unknown[])[at] = {});
      continue;
    }
    if (last) current[token] = value;
    else {
      const holder: Record<string, unknown> = current;
      current = step(Object.hasOwn(holder, token) ? holder[token] : undefined, () => (holder[token] = {}));
    }
  }
}

function step(existing: unknown, create: () => unknown): Tree {
  if (existing === undefined) return create() as Tree;
  if (Array.isArray(existing) || isRecord(existing)) return existing as Tree;
  throw invalid('pointer_unreachable');
}

/**
 * Calls `visit` for every place the pointer names, with the holder and the key, so that the
 * caller can replace or remove the value there. `*` matches every member or item.
 */
export function visitAt(root: unknown, tokens: readonly string[], visit: (holder: Tree, key: string | number) => void): void {
  const [token, ...rest] = tokens;
  if (token === undefined || !(Array.isArray(root) || isRecord(root))) return;
  const keys: (string | number)[] = [];
  if (token === '*') keys.push(...(Array.isArray(root) ? root.keys() : Object.keys(root)));
  else if (Array.isArray(root)) {
    if (isIndex(token) && Number(token) < root.length) keys.push(Number(token));
  } else if (Object.hasOwn(root, token)) keys.push(token);
  // From the end, so that removing an item of an array does not move the ones still to visit.
  for (const key of keys.reverse()) {
    if (rest.length === 0) visit(root, key);
    else visitAt((root as Record<string | number, unknown>)[key], rest, visit);
  }
}
