/** JSON pointers as the action gateway reads them (RFC 6901, and `*` for every member in a mask). */
import { isPlainObject, type JsonValue } from './kernel.js';
import { RESERVED, type Schema } from './schema.js';

export type Path = readonly string[];

/** The tokens of a pointer, or `undefined` for anything that is not one the gateway takes. */
export function tokensOf(value: unknown): Path | undefined {
  if (typeof value !== 'string' || value.length > 512 || (value !== '' && !value.startsWith('/'))) return undefined;
  if (value === '') return [];
  const tokens = value.slice(1).split('/');
  if (tokens.length > 16 || tokens.some((token) => /~(?![01])/.test(token))) return undefined;
  const read = tokens.map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));
  return read.some((token) => RESERVED.has(token)) ? undefined : read;
}

export const pointer = (options: { readonly wildcard?: boolean; readonly root?: boolean }): Schema<string> => ({
  check(value, path, issues) {
    const tokens = tokensOf(value);
    if (!tokens || (tokens.length === 0 && !options.root)) issues.add(path, 'must be a pointer such as /items/0/amount');
    else if (!options.wildcard && tokens.includes('*')) issues.add(path, 'may not hold *');
  },
});

/** Whether a template is one the gateway takes: every placeholder is closed and is a pointer. */
export function isTemplate(template: string): boolean {
  let outside = '';
  let from = 0;
  // Read once from left to right: a search that starts again at every `{{` would take long on many of them.
  for (let open = template.indexOf('{{'); open >= 0; open = template.indexOf('{{', from)) {
    const close = template.indexOf('}}', open + 3);
    if (close < 0 || (tokensOf(template.slice(open + 2, close))?.length ?? 0) === 0) return false;
    outside += template.slice(from, open);
    from = close + 2;
  }
  outside += template.slice(from);
  return !outside.includes('{{') && !outside.includes('}}');
}

/** Every value at a path; `*` stands for each member or item. */
export function valuesAt(root: JsonValue, path: Path): readonly JsonValue[] {
  const [token, ...rest] = path;
  if (token === undefined) return [root];
  if (Array.isArray(root)) {
    const items = root as readonly JsonValue[];
    const chosen = token === '*' ? items : /^\d+$/.test(token) ? items.slice(Number(token), Number(token) + 1) : [];
    return chosen.flatMap((item) => valuesAt(item, rest));
  }
  if (!isPlainObject(root)) return [];
  const names = token === '*' ? Object.keys(root) : Object.hasOwn(root, token) ? [token] : [];
  return names.flatMap((name) => valuesAt(root[name] as JsonValue, rest));
}

/** Calls `visit` with the path of every member of every object. */
export function walkFields(root: JsonValue, visit: (path: Path, name: string) => void, at: Path = []): void {
  if (Array.isArray(root)) (root as readonly JsonValue[]).forEach((item, index) => walkFields(item, visit, [...at, String(index)]));
  else if (isPlainObject(root)) {
    for (const [name, value] of Object.entries(root)) {
      visit([...at, name], name);
      walkFields(value as JsonValue, visit, [...at, name]);
    }
  }
}

/** Whether a mask rule hides the place, or something the place is inside of. */
export const covers = (mask: Path, place: Path): boolean => mask.length <= place.length && mask.every((token, index) => token === '*' || token === place[index]);

/** Whether two paths can name the same place, or one a place inside the other. */
export const meets = (left: Path, right: Path): boolean => left.slice(0, right.length).every((token, index) => token === right[index] || token === '*' || right[index] === '*');
