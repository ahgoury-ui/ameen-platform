/**
 * JSON that came as text from outside. Read as one whole value or not at all, and never deeper
 * than everything after it can follow. The depth is counted on the text, before anything is built.
 */
import type { JsonValue } from '@ameen/kernel';

export const MAX_JSON_DEPTH = 64;

/** How deep the lists and objects of a JSON text nest. Brackets inside texts do not count. */
function depthOf(text: string): number {
  let [depth, deepest, inText] = [0, 0, false];
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (inText) {
      if (char === 0x5c) index += 1;
      else if (char === 0x22) inText = false;
    } else if (char === 0x22) inText = true;
    else if (char === 0x7b || char === 0x5b) deepest = Math.max(deepest, (depth += 1));
    else if (char === 0x7d || char === 0x5d) depth -= 1;
  }
  return deepest;
}

/** The value, or `undefined` when the text is not one JSON value of an allowed depth. A member called `__proto__` is dropped. */
export function readJson(text: string, maxDepth = MAX_JSON_DEPTH): JsonValue | undefined {
  if (depthOf(text) > maxDepth) return undefined;
  try {
    return JSON.parse(text, (key, value: unknown) => (key === '__proto__' ? undefined : value)) as JsonValue;
  } catch {
    return undefined;
  }
}
