/**
 * Puts together what the container image holds, out of a tree that is built: compiled code, the
 * packs, the tables of laws and standards, the widget, the console and the libraries they need. No
 * source, no test, no tool of the builder and no development key goes along (decision 0098).
 * Usage: node tools/assemble-image.mjs <empty directory>
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DATA_OF, LEFT_OUT, ONLY_FILES_OF, PROGRAMS } from './lib/image-parts.mjs';
import { repoRoot } from './lib/files.mjs';

const OWN = '@ameen/';
const LEGAL = /^(?:licen[cs]e|notice|copying)[^/]*$/i;

/** @param {string} path @returns {any} */
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/**
 * Every file below a directory, with forward slashes, `node_modules` left out.
 * @param {string} directory
 * @param {string} [within]
 * @returns {string[]}
 */
function filesOf(directory, within = '') {
  return readdirSync(join(directory, within), { withFileTypes: true }).flatMap((entry) => {
    const path = within === '' ? entry.name : `${within}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesOf(directory, path);
    return entry.isFile() ? [path] : [];
  });
}

/** @param {string} from @param {string} to @param {readonly string[]} files */
function copy(from, to, files) {
  for (const file of files) {
    mkdirSync(dirname(join(to, file)), { recursive: true });
    cpSync(join(from, file), join(to, file));
  }
}

/** The directories under packs/ that are packs. Each goes along whole: its signature covers every file. @param {string} root */
const packsOf = (root) => readdirSync(join(root, 'packs')).filter((name) => existsSync(join(root, 'packs', name, 'pack.json')));

/** @param {string} root @param {string} name @param {string} out */
function takePackage(root, name, out) {
  const [from, to] = [join(root, 'packages', name), join(out, 'packages', name)];
  if (!existsSync(join(from, 'dist/index.js'))) throw new Error(`packages/${name} is not built`);
  const { version, type, exports, dependencies = {}, optionalDependencies = {} } = json(join(from, 'package.json'));
  copy(from, to, [...filesOf(from, 'dist').filter((path) => !LEFT_OUT.test(path)), ...(DATA_OF[name] ?? []).flatMap((data) => (data.includes('.') ? [data] : filesOf(from, data)))]);
  writeFileSync(join(to, 'package.json'), JSON.stringify({ name: `${OWN}${name}`, version, type, exports: { '.': exports['.'].default }, dependencies, optionalDependencies }, null, 2));
  mkdirSync(join(out, 'node_modules/@ameen'), { recursive: true });
  // Windows, where only tests do this, makes no other kind without a special right.
  if (process.platform === 'win32') symlinkSync(to, join(out, 'node_modules', OWN, name), 'junction');
  else symlinkSync(`../../packages/${name}`, join(out, 'node_modules', OWN, name));
  return { ...dependencies, ...optionalDependencies };
}

/** @param {string} root @param {string} name @param {string} out @returns {Record<string, string>} what it needs in turn */
function takeLibrary(root, name, out) {
  const [from, to] = [join(root, 'node_modules', name), join(out, 'node_modules', name)];
  const { dependencies = {} } = json(join(from, 'package.json'));
  const only = ONLY_FILES_OF[name];
  const files = filesOf(from);
  const legal = files.filter((path) => LEGAL.test(path));
  copy(from, to, ['package.json', ...legal, ...(only ?? files.filter((path) => path !== 'package.json' && !legal.includes(path) && !LEFT_OUT.test(path)))]);
  if (existsSync(join(from, 'node_modules'))) throw new Error(`${name} has packages of its own, which this does not copy`);
  return only ? {} : dependencies;
}

/**
 * Of what the console is built from, the records and licences: its code is one file with all of them in it, and
 * whoever looks for known weaknesses finds them only by such a record. Nothing loads them from there.
 * @param {string} root @param {string} out
 */
function recordBundled(root, out) {
  const needed = Object.keys(json(join(root, 'apps/console/package.json')).dependencies ?? {}).filter((name) => !name.startsWith(OWN));
  /** @type {string[]} */
  const bundled = [];
  for (const name of needed) {
    if (bundled.includes(name)) continue;
    bundled.push(name);
    const from = join(root, 'node_modules', name);
    needed.push(...Object.keys(json(join(from, 'package.json')).dependencies ?? {}));
    copy(from, join(out, 'apps/console/node_modules', name), readdirSync(from).filter((path) => path === 'package.json' || LEGAL.test(path)));
  }
  return bundled;
}

/**
 * @param {{ out: string, root?: string }} options
 * @returns {{ packages: string[], libraries: string[], bundled: string[], packs: string[] }}
 */
export function assemble({ out, root = repoRoot }) {
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  mkdirSync(out, { recursive: true });
  const packages = readdirSync(join(root, 'packages'));
  const needed = packages.flatMap((name) => Object.keys(takePackage(root, name, out))).filter((name) => !name.startsWith(OWN));
  /** @type {string[]} */
  const libraries = [];
  for (const name of needed) {
    if (libraries.includes(name)) continue;
    libraries.push(name);
    needed.push(...Object.keys(takeLibrary(root, name, out)));
  }
  const packs = packsOf(root);
  for (const pack of packs) copy(root, out, filesOf(root, `packs/${pack}`));
  copy(root, out, readdirSync(join(root, 'frameworks')).map((name) => `frameworks/${name}`));
  copy(root, out, filesOf(root, 'dist/packs').filter((path) => !LEFT_OUT.test(path)));
  for (const app of ['widget', 'console']) {
    const built = existsSync(join(root, `apps/${app}/dist`)) ? filesOf(root, `apps/${app}/dist`).filter((path) => !LEFT_OUT.test(path)) : [];
    if (built.length === 0) throw new Error(`apps/${app} is not built`);
    copy(root, out, built);
  }
  const bundled = recordBundled(root, out);
  copy(root, out, PROGRAMS.map((name) => `tools/${name}`));
  const { name, version } = json(join(root, 'package.json'));
  writeFileSync(join(out, 'package.json'), JSON.stringify({ name, version, private: true, type: 'module' }, null, 2));
  return { packages, libraries, bundled, packs };
}

if (process.argv[1] === import.meta.filename) {
  const [directory] = process.argv.slice(2);
  try {
    if (!directory) throw new Error('name an empty directory');
    const { packages, libraries, packs } = assemble({ out: resolve(directory) });
    console.log(`assemble-image: ${packages.length} packages, libraries ${libraries.join(', ')}; packs ${packs.join(', ')}`);
  } catch (error) {
    console.error(`assemble-image: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
