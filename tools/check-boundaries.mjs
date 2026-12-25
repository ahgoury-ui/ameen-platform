/**
 * Module boundary check (build plan, Part 2 rule 6; docs/decisions/0001-dependency-table.md).
 * Usage: node tools/check-boundaries.mjs [--root <dir>]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import ts from 'typescript';
import { isCodeFile, isTestFile, listFiles, report, rootFromArgs } from './lib/files.mjs';
import { hiddenAccesses } from './lib/hidden-access.mjs';
import { hookProblems } from './lib/hook-code.mjs';
import { importedConstructions, moduleReferences, openImports, parse } from './lib/imports.mjs';
import { isKnownPackage, mayDependOn } from './lib/layers.mjs';

const SCOPE = '@ameen/';
const HTTP_PACKAGES = new Set(['server', 'channels']);
const CRYPTO_DIRECTORY = 'packages/kernel/src/crypto/';
/** What a pack's hooks may import. */
const HOOK_PACKAGES = new Set(['@ameen/kernel', '@ameen/packs']);
/** The one file under packs/ that belongs to no pack: it names the hooks a build contains. */
const HOOK_MAP = 'packs/hooks.ts';
/** Names by which the platform's concrete adapters are recognised. */
const CONCRETE_ADAPTER = /(Adapter|Store|Provider|Executor|Connector)$/;
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/** @typedef {{ kind: string, name: string, directory: string }} Unit a package, app or pack */

const root = rootFromArgs();
/** @type {string[]} */
const violations = [];

/** @param {string} path */
const read = (path) => readFileSync(join(root, path), 'utf8');

/**
 * @param {string} kind
 * @returns {Unit[]}
 */
function unitsIn(kind) {
  if (!existsSync(join(root, kind))) return [];
  return readdirSync(join(root, kind), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({ kind, name, directory: `${kind}/${name}` }));
}

/**
 * Why `unit` may not depend on the module `specifier`, or undefined when it may.
 * @param {Unit} unit
 * @param {string} specifier
 * @returns {string | undefined}
 */
function dependencyProblem(unit, specifier) {
  if (/^(@types\/)?express(\/|$)/.test(specifier)) {
    const allowed = unit.kind === 'packages' && HTTP_PACKAGES.has(unit.name);
    return allowed ? undefined : 'only server and channels may use the HTTP library';
  }
  if (!specifier.startsWith(SCOPE)) return undefined;
  const [target = '', ...rest] = specifier.slice(SCOPE.length).split('/');
  if (!isKnownPackage(target)) return `${SCOPE}${target} is not in the layer table`;
  if (rest.length > 0) return `deep import of ${specifier}; use ${SCOPE}${target}`;
  if (unit.kind !== 'packages' || target === unit.name || mayDependOn(unit.name, target)) return undefined;
  return `${unit.name} may not depend on ${target}`;
}

/**
 * What the code of a pack may name: its hooks reach the kernel, the hook types and each other, and
 * nothing of Node.js or npm. Tests of a pack may use any package. Decision 0036.
 * @param {string} path
 * @param {string} specifier
 * @returns {string | undefined}
 */
function packProblem(path, specifier) {
  if (/^packs\/[^/]+\/tests\//.test(path)) return undefined;
  if (HOOK_PACKAGES.has(specifier)) return undefined;
  const directory = /^packs\/[^/]+\/hooks(?=\/)/.exec(path)?.[0];
  const target = posix.join(dirname(path), specifier);
  if (directory) return specifier.startsWith('.') && target.startsWith(`${directory}/`) ? undefined : `a hook imports only ${[...HOOK_PACKAGES].join(', ')} and files of its own hooks/, not ${specifier}`;
  if (path === HOOK_MAP) return /^packs\/[^/]+\/hooks\/index\.js$/.test(target) ? undefined : `${HOOK_MAP} imports only the hooks/index.js of packs, not ${specifier}`;
  return 'code of a pack belongs in hooks/ or tests/';
}

/**
 * @param {Unit} unit
 * @param {string} path
 * @param {string} specifier
 * @returns {string | undefined}
 */
function importProblem(unit, path, specifier) {
  const ofPack = unit.kind === 'packs' ? packProblem(path, specifier) : undefined;
  if (ofPack) return ofPack;
  if (path === HOOK_MAP) return undefined;
  if (/^(node:)?crypto$/.test(specifier)) {
    return path.startsWith(CRYPTO_DIRECTORY) ? undefined : `only ${CRYPTO_DIRECTORY} may import node:crypto`;
  }
  if (/^\.{1,2}(\/|$)/.test(specifier)) {
    const target = posix.join(dirname(path), specifier);
    const inside = target === unit.directory || target.startsWith(`${unit.directory}/`);
    return inside ? undefined : `relative import ${specifier} leaves ${unit.directory}`;
  }
  if (/^(\/|file:|[a-z]:[\\/])/i.test(specifier)) return `absolute import ${specifier}`;
  return dependencyProblem(unit, specifier);
}

/**
 * Lines that another rule has already refused are not reported a second time.
 * @param {import('typescript').SourceFile} source
 * @param {string} path
 */
function checkHook(source, path) {
  for (const { line, problem } of hookProblems(source)) {
    const place = `${path}:${line}: `;
    if (!violations.some((violation) => violation.startsWith(place))) violations.push(`${place}${problem}`);
  }
}

/**
 * @param {Unit} unit
 * @param {string} path
 */
function checkSource(unit, path) {
  const source = parse(path, read(path));
  for (const { specifier, line } of moduleReferences(source)) {
    const problem = importProblem(unit, path, specifier);
    if (problem) violations.push(`${path}:${line}: ${problem}`);
  }
  if (unit.kind === 'packs' && !isTestFile(path)) {
    const computed = openImports(source);
    for (const line of computed) violations.push(`${path}:${line}: a hook cannot load a module by a name it computes`);
  }
  // Browser code has no other source of randomness: the kernel registry is built on node:crypto.
  const mayUseWebCrypto = unit.kind === 'apps' || path.startsWith(CRYPTO_DIRECTORY);
  for (const { kind, name, line } of hiddenAccesses(source)) {
    if (kind === 'loader') violations.push(`${path}:${line}: indirect module loader ${name}; use import`);
    else if (!mayUseWebCrypto) violations.push(`${path}:${line}: only ${CRYPTO_DIRECTORY} may use the global crypto object`);
  }
  if (unit.kind === 'packs' && !isTestFile(path)) checkHook(source, path);
  const mayConstruct = isTestFile(path) || unit.directory === 'packages/server';
  if (mayConstruct) return;
  for (const { name, from, line } of importedConstructions(source)) {
    if (from.startsWith(SCOPE) && CONCRETE_ADAPTER.test(name)) {
      violations.push(`${path}:${line}: only server constructs concrete adapters (${name} from ${from})`);
    }
  }
}

/**
 * @param {string} text
 * @param {string} needle
 */
function lineContaining(text, needle) {
  return text.split('\n').findIndex((line) => line.includes(needle)) + 1;
}

/** @param {Unit} unit */
function checkManifest(unit) {
  const path = `${unit.directory}/package.json`;
  if (!existsSync(join(root, path))) {
    if (unit.kind === 'packages') violations.push(`${path}:0: missing manifest`);
    return;
  }
  const text = read(path);
  const manifest = JSON.parse(text);
  if (unit.kind === 'packages' && manifest.name !== `${SCOPE}${unit.name}`) {
    violations.push(`${path}:${lineContaining(text, '"name"')}: name must be ${SCOPE}${unit.name}`);
  }
  for (const name of DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}))) {
    const problem = dependencyProblem(unit, name);
    if (problem) violations.push(`${path}:${lineContaining(text, `"${name}":`)}: ${problem}`);
  }
}

/** @param {Unit} unit */
function checkProjectReferences(unit) {
  const path = `${unit.directory}/tsconfig.json`;
  if (unit.kind !== 'packages' || !existsSync(join(root, path))) return;
  const text = read(path);
  const { config, error } = ts.parseConfigFileTextToJson(path, text);
  if (error) violations.push(`${path}:0: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  for (const { path: reference } of config?.references ?? []) {
    const target = /^packages\/([^/]+)/.exec(posix.join(unit.directory, reference))?.[1];
    const problem = target ? dependencyProblem(unit, SCOPE + target) : `reference ${reference} is not a package`;
    if (problem) violations.push(`${path}:${lineContaining(text, reference)}: ${problem}`);
  }
}

const packages = unitsIn('packages');
if (packages.length === 0) violations.push('packages:0: no packages found; nothing was checked');
for (const { name, directory } of packages) {
  if (!isKnownPackage(name)) violations.push(`${directory}:0: package is not in the layer table (tools/lib/layers.mjs)`);
}
let files = 0;
for (const unit of [...packages, ...unitsIn('apps'), ...unitsIn('packs')]) {
  checkManifest(unit);
  checkProjectReferences(unit);
  for (const path of listFiles(root, unit.directory).filter(isCodeFile)) {
    checkSource(unit, path);
    files += 1;
  }
}
// Files directly under packs/, which are in no pack.
for (const path of listFiles(root, 'packs').filter((name) => isCodeFile(name) && name.split('/').length === 2)) {
  if (path !== HOOK_MAP) violations.push(`${path}:0: only ${HOOK_MAP} may be directly under packs/`);
  checkSource({ kind: 'packs', name: '', directory: 'packs' }, path);
  files += 1;
}
report('boundaries', violations, `${packages.length} packages, ${files} source files`);
