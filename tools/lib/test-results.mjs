/**
 * What became of every test of a run, as lines of JSON: a reporter for `node --test`, used beside
 * the one that prints. The check of the threat model reads this file, so that a test it names is
 * one that ran in this very run and is not run a second time (tools/check-threat-model.mjs).
 * A line is `{ file, name, result }` with `result` one of `pass`, `fail`, `skip` and `todo`, and
 * the reason a skipped test gives. A test inside a suite is named `suite > test`.
 */
import { relative } from 'node:path';

/** Where the test stage writes, under the tree that is tested. `dist/` is never part of the repository. */
export const RESULTS_FILE = 'dist/test-results.jsonl';

/**
 * @param {string} root the directory the paths are told from
 * @param {string | undefined} file
 */
const told = (root, file) => (file === undefined ? '' : relative(root, file).replaceAll('\\', '/'));

/**
 * @param {{ skip?: unknown, todo?: unknown }} data
 * @param {'pass' | 'fail'} outcome
 * @returns {{ result: string, reason?: string }}
 */
function resultOf(data, outcome) {
  // Asked first: a test that is marked as to do, or skipped, ran nothing that counts, however it ended.
  for (const mark of /** @type {const} */ (['skip', 'todo'])) {
    const said = data[mark];
    if (said !== undefined && said !== false) return { result: mark, ...(typeof said === 'string' && said !== '' ? { reason: said } : {}) };
  }
  return { result: outcome };
}

/**
 * @param {AsyncIterable<{ type: string, data: { name?: string, nesting?: number, file?: string, skip?: unknown, todo?: unknown } }>} source
 */
export default async function* testResults(source) {
  const root = process.cwd();
  /** The names of the suites a test stands in, for each file: files run at the same time. */
  const open = new Map();
  yield `${JSON.stringify({ started: new Date().toISOString(), node: process.version, platform: process.platform })}\n`;
  for await (const { type, data } of source) {
    const file = told(root, data.file);
    const nesting = data.nesting ?? 0;
    if (type === 'test:start') {
      const names = open.get(file) ?? [];
      names.length = nesting;
      names[nesting] = data.name ?? '';
      open.set(file, names);
    } else if (type === 'test:pass' || type === 'test:fail') {
      const above = (open.get(file) ?? []).slice(0, nesting);
      const name = [...above, data.name ?? ''].join(' > ');
      yield `${JSON.stringify({ file, name, ...resultOf(data, type === 'test:pass' ? 'pass' : 'fail') })}\n`;
    }
  }
}
