/**
 * Proves that the conformance suite notices a missing tenant filter: removes each one in turn, in
 * a temporary copy, and requires the tenant boundary cases to fail. Also keeps each filter but moves
 * it behind the limit or the ranking, where it hides foreign rows and loses the tenant's own.
 * Never writes to the work tree.
 * Memory and SQLite always run; PostgreSQL runs, without row-level security, when TEST_POSTGRES_URL is set and pg is installed.
 * A mutant that a case catches only because something did not happen in time is reported: load on the
 * machine could do the same, so that is no proof. MUTATION_VERBOSE=1 names the case that caught each.
 * Usage: node tools/mutate-store-tenant-filters.mjs [--root <dir>] [--only <text in the name of a mutant>]
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { listFiles, rootFromArgs } from './lib/files.mjs';

const RUNNER = join(import.meta.dirname, 'lib/store-mutant-runner.mjs');
const STORE = 'packages/store';
const TIMEOUT_MS = 300_000;
/** A failure like these says that the mutant is broken SQL, not that the suite saw a leak. */
const BROKEN_MUTANT = /syntax error|no such column|does not exist|could not determine|does not match any|no unique or exclusion/i;

/** A failure like these says that time ran out, not that a tenant saw or lost something. */
const TIMED_OUT = /did not happen in|timed? ?out|took too long|no database connection became free/i;

/** @typedef {'memory' | 'sqlite' | 'postgres'} Adapter */
/** @typedef {{ path: string, from: number, to: number, text: string }} Edit offsets in the original file */
/** @typedef {{ name: string, adapters: readonly Adapter[], edits: Edit[] }} Mutant */

/**
 * What counts as a tenant filter, and what takes its place. SQL stays valid and keeps its parameters.
 * @type {{ files: RegExp, pattern: RegExp, replacement: string, adapters: Adapter[] }[]}
 */
const RULES = [
  // Shared by every adapter, so one adapter is enough to judge them.
  { files: /^src\/front\//, pattern: /\btenantIdOf\(scope\)/g, replacement: '(scope?.tenantId)', adapters: ['memory'] },
  { files: /^src\/front\//, pattern: /\bassertPlatformScope\(scope\)/g, replacement: 'void scope', adapters: ['memory'] },
  { files: /^src\/memory\//, pattern: /\bdata\.of\(tenantId\)/g, replacement: "data.of('shared')", adapters: ['memory'] },
  { files: /^src\/(sql|sqlite|postgres)\//, pattern: /\b(?:\w+\.)?tenant_id = \$1\b/g, replacement: 'CAST($1 AS text) IS NOT NULL', adapters: ['sqlite', 'postgres'] },
  { files: /^migrations\/postgres\//, pattern: /\bj\.tenant_id = due\.tenant_id\b/g, replacement: 'true', adapters: ['postgres'] },
];

const root = rootFromArgs(['only']);
const only = process.argv.includes('--only') ? (process.argv[process.argv.indexOf('--only') + 1] ?? '') : '';
/** Why PostgreSQL is left out, if it is. */
const noPostgres = [
  process.env['TEST_POSTGRES_URL'] ? '' : 'TEST_POSTGRES_URL is not set',
  existsSync(join(root, 'node_modules/pg')) ? '' : 'the optional package "pg" is not installed',
].filter(Boolean).join(' and ');
const files = [...listFiles(root, `${STORE}/src`), ...listFiles(root, `${STORE}/tests`), ...listFiles(root, `${STORE}/migrations`)]
  .map((path) => path.slice(STORE.length + 1))
  .filter((path) => !path.endsWith('.test.ts'));
const texts = new Map(files.map((path) => [path, readFileSync(join(root, STORE, path), 'utf8')]));

/** @param {string} path @param {number} offset */
const place = (path, offset) => `${path}:${(texts.get(path) ?? '').slice(0, offset).split('\n').length}`;

/** @returns {Mutant[]} one for every place a rule matches */
function filterMutants() {
  return RULES.flatMap(({ files: scope, pattern, replacement, adapters }) =>
    [...texts].filter(([path]) => scope.test(path)).flatMap(([path, text]) =>
      [...text.matchAll(pattern)].map((match) => ({
        name: `${place(path, match.index)} ${match[0]}`,
        adapters,
        edits: [{ path, from: match.index, to: match.index + match[0].length, text: replacement }],
      }))));
}

/** @param {string} path @param {string} text @returns {{ from: number, to: number }[]} the inside of every string and template */
function literals(path, text) {
  /** @type {{ from: number, to: number }[]} */
  const found = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) found.push({ from: node.getStart() + 1, to: node.getEnd() - 1 });
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return found;
}

/**
 * The filter applied last: a query with a limit runs for all tenants, and the tenant's rows are
 * picked from what is left. For vectors this is ranking before filtering; there the query already
 * joins its candidates to the tenant again, so that removing the first filter does the same.
 * The memory adapter cannot make this mistake: it takes the tenant's own map before anything else.
 * @returns {Mutant[]}
 */
function orderMutants() {
  return [...texts].filter(([path]) => path.startsWith('src/sql/')).flatMap(([path, text]) =>
    literals(path, text).flatMap(({ from, to }) => {
      const query = text.slice(from, to);
      if (!/^SELECT /.test(query) || !query.includes('tenant_id = $1') || !/LIMIT|\$\{sql\}/.test(query)) return [];
      const inner = query.replace(/^SELECT /, 'SELECT tenant_id AS ranked_tenant, ').replace('tenant_id = $1', 'CAST($1 AS text) IS NOT NULL');
      return [{ name: `${place(path, from)} limit before tenant filter`, adapters: /** @type {const} */ (['sqlite', 'postgres']), edits: [{ path, from, to, text: `SELECT * FROM (${inner}) AS ranked WHERE ranked_tenant = $1` }] }];
    }));
}

/**
 * The tenant in a unique key: dropped from the key, and from the ON CONFLICT clauses that name that key.
 * Plain indexes are left out: without the tenant they are slower, not wrong.
 * @returns {Mutant[]}
 */
function keyMutants() {
  return /** @type {const} */ (['sqlite', 'postgres']).flatMap((adapter) =>
    [...texts].filter(([path]) => path.startsWith(`migrations/${adapter}/`)).flatMap(([path, text]) =>
      [...text.matchAll(/(PRIMARY KEY|CREATE UNIQUE INDEX \w+ ON \w+) \((tenant_id, )([^)]*)\)/g)].map((match) => {
        const from = match.index + (match[1] ?? '').length + 2;
        const table = / ON (\w+)$/.exec(match[1] ?? '')?.[1] ?? [...text.slice(0, match.index).matchAll(/CREATE TABLE (\w+)/g)].at(-1)?.[1];
        const clause = `ON CONFLICT (tenant_id, ${match[3]})`;
        const conflicts = [...texts].filter(([source]) => source.startsWith('src/sql/')).flatMap(([source, code]) =>
          [...code.matchAll(/ON CONFLICT \(tenant_id, [^)]*\)/g)].filter((found) => found[0] === clause && [...code.slice(0, found.index).matchAll(/INSERT INTO (\w+)/g)].at(-1)?.[1] === table)
            .map((found) => ({ path: source, from: found.index + 13, to: found.index + 13 + 'tenant_id, '.length, text: '' })));
        return { name: `${place(path, match.index)} tenant_id in the unique key of ${table} (${match[3]})`, adapters: [adapter], edits: [{ path, from, to: from + 'tenant_id, '.length, text: '' }, ...conflicts] };
      })));
}

/** @param {string} path @param {string} text */
function emit(path, text) {
  if (!path.endsWith('.ts')) return { path, text };
  const { outputText } = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true } });
  return { path: path.replace(/\.ts$/, '.js'), text: outputText };
}

/** @param {string} directory @param {string} path @param {string} text */
function write(directory, path, text) {
  const target = join(directory, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

/** Copies an installed package and what it needs. @param {string} name @param {string} target */
function copyInstalled(name, target) {
  const from = join(root, 'node_modules', name);
  cpSync(from, join(target, 'node_modules', name), { recursive: true });
  const { dependencies = {} } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(dependencies)) copyInstalled(dependency, target);
}

/** The compiled kernel and store, from which each mutant starts. @param {string} work */
function prepare(work) {
  const kernel = join(work, 'node_modules/@ameen/kernel');
  write(kernel, 'package.json', JSON.stringify({ name: '@ameen/kernel', type: 'module', exports: './index.js' }));
  for (const path of listFiles(root, 'packages/kernel/src')) {
    const file = emit(path.slice('packages/kernel/src/'.length), readFileSync(join(root, path), 'utf8'));
    write(kernel, file.path, file.text);
  }
  if (!noPostgres) copyInstalled('pg', work);
  write(join(work, 'base'), 'package.json', '{ "type": "module" }');
  for (const [path, text] of texts) {
    const file = emit(path, text);
    write(join(work, 'base'), file.path, file.text);
  }
}

/** What the mutant changes, line by line. @param {Mutant} mutant */
const changesOf = ({ edits }) => edits.map(({ path, from, to, text }) => {
  const source = texts.get(path) ?? '';
  const [start, end] = [source.lastIndexOf('\n', from - 1) + 1, source.indexOf('\n', to)];
  const line = source.slice(start, end < 0 ? undefined : end).trim();
  return `${place(path, from)}\n             was: ${line}\n             now: ${(source.slice(start, from) + text + source.slice(to, end < 0 ? undefined : end)).trim()}`;
});

/** @param {string} work @param {string} label @param {Mutant} mutant */
function applyMutant(work, label, mutant) {
  const copy = join(work, label);
  cpSync(join(work, 'base'), copy, { recursive: true });
  for (const path of new Set(mutant.edits.map((edit) => edit.path))) {
    const edits = mutant.edits.filter((edit) => edit.path === path).sort((a, b) => b.from - a.from);
    const mutated = edits.reduce((text, edit) => text.slice(0, edit.from) + edit.text + text.slice(edit.to), texts.get(path) ?? '');
    const file = emit(path, mutated);
    write(copy, file.path, file.text);
  }
  return copy;
}

/**
 * @param {string} work @param {string} copy @param {Adapter} adapter @param {string} label
 * @returns {Promise<{ outcome: 'passed' | 'failed' | 'timed out' | 'broken', detail: string }>}
 */
function judge(work, copy, adapter, label) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', RUNNER, copy, adapter, join(work, `data-${label}`), label], { stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.on('close', (code) => {
      if (code === 0) return resolve({ outcome: 'passed', detail: '' });
      const line = output.trim().split('\n').at(-1) ?? '';
      if (code !== 1 || !line.startsWith('{')) return resolve({ outcome: 'broken', detail: errors.trim().split('\n').slice(0, 8).join('\n') || `ended with ${code}` });
      const { case: name, error } = JSON.parse(line);
      if (BROKEN_MUTANT.test(error)) return resolve({ outcome: 'broken', detail: error });
      resolve(TIMED_OUT.test(error) ? { outcome: 'timed out', detail: `${name}: ${error}` } : { outcome: 'failed', detail: name });
    });
  });
}

/** @template T @param {T[]} items @param {(item: T, index: number) => Promise<void>} work */
async function inParallel(items, work) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await work(/** @type {T} */ (items[index]), index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, Math.max(2, availableParallelism() - 2)) }, lane));
}

async function main() {
  if (noPostgres && process.env['REQUIRE_POSTGRES'] === '1') throw new Error(`REQUIRE_POSTGRES=1, but ${noPostgres}`);
  const work = mkdtempSync(join(tmpdir(), 'ameen-mutants-'));
  try {
    prepare(work);
    /** @type {Adapter[]} */
    const adapters = noPostgres ? ['memory', 'sqlite'] : ['memory', 'sqlite', 'postgres'];
    for (const adapter of adapters) {
      const { outcome, detail } = await judge(work, join(work, 'base'), adapter, `base_${adapter}`);
      if (outcome !== 'passed') throw new Error(`the unchanged ${adapter} adapter does not pass: ${detail}`);
    }
    const [filters, moved, keys] = [filterMutants(), orderMutants(), keyMutants()];
    if (moved.length === 0) throw new Error('no query with a limit was found: orderMutants is out of date');
    const mutants = [...filters, ...moved, ...keys].filter(({ name }) => name.includes(only));
    if (mutants.length === 0) throw new Error(`no mutant has "${only}" in its name`);
    for (const { files: scope, pattern } of RULES) if (![...texts].some(([path, text]) => scope.test(path) && text.search(pattern) >= 0)) throw new Error(`nothing matches ${pattern}: the rule is out of date`);
    const runs = mutants.flatMap((mutant) => mutant.adapters.filter((adapter) => adapters.includes(adapter)).map((adapter) => ({ mutant, adapter })));
    /** @type {Record<string, { killed: number, bad: number }>} */
    const totals = Object.fromEntries(adapters.map((adapter) => [adapter, { killed: 0, bad: 0 }]));
    let late = 0;
    await inParallel(runs, async ({ mutant, adapter }, index) => {
      const label = `m${index}`;
      const { outcome, detail } = await judge(work, applyMutant(work, label, mutant), adapter, label);
      const total = /** @type {{ killed: number, bad: number }} */ (totals[adapter]);
      if (outcome === 'timed out') late += 1;
      if (outcome === 'failed' || outcome === 'timed out') total.killed += 1;
      else total.bad += 1;
      const verdict = { failed: 'killed  ', passed: 'SURVIVED', broken: 'BROKEN  ', 'timed out': 'killed BY TIMEOUT ONLY' }[outcome];
      if (outcome !== 'failed' || process.env['MUTATION_VERBOSE'] === '1') console.log([`${verdict} ${label} ${adapter}: ${mutant.name}`, ...(outcome === 'failed' ? [] : changesOf(mutant)), detail].filter(Boolean).join('\n           '));
      rmSync(join(work, label), { recursive: true, force: true, maxRetries: 5 });
    });
    for (const adapter of adapters) console.log(`store mutations: ${adapter}: ${totals[adapter]?.killed} killed, ${totals[adapter]?.bad} not`);
    const bad = Object.values(totals).reduce((sum, total) => sum + total.bad, 0);
    console.log(`store mutations: ${mutants.length} mutants (${filters.length} filters, ${moved.length} filters after a limit, ${keys.length} unique keys${only && `, of which "${only}"`}), ${runs.length} runs, ${bad} survivors, ${late} killed by a timeout only${noPostgres && `; PostgreSQL NOT run: ${noPostgres}`}`);
    process.exitCode = bad === 0 ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 10 });
  }
}

await main();
