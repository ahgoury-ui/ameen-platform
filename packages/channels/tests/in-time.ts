import { Script, createContext } from 'node:vm';

/**
 * Runs what is given and stops it after ten seconds, also inside one regular expression: what
 * should take milliseconds and never comes to an end fails its test, and does not hold the run.
 */
export function inTime<T>(run: () => T): T {
  return new Script('run()').runInContext(createContext({ run }), { timeout: 10_000 }) as T;
}
/** So many signs that hide a number, of every kind and mixed, with what may stand between their groups. */
export const MASKS: readonly string[] = ['*', '•', '●', 'x', 'X', '*x', 'x*', '**x', 'xx•', '****', 'xxxx'].flatMap((signs) => ['', ' ', '-', '- '].map((between) => `${signs}${between}`.repeat(2000).slice(0, 2000).trim()));
