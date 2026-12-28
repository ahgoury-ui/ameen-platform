/**
 * The list of parts of each image of the release (CycloneDX), made by syft from the image that was scanned,
 * and refused when a part that must be in it is missing: a list that leaves things out is worse than none.
 * Usage: node tools/release/sbom.mjs <directory>
 *   DIGEST  the index, which is in the registry of this job
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHITECTURES, STAGE, needed, root, run, whenStarted, wrong } from './common.mjs';
import { platformDigest } from './join.mjs';

/** Of the base, and what is copied beside it: the C library, OpenSSL, Node itself, and the program that starts the reader. */
const BASE = Object.freeze(['libc6', 'libssl3t64', 'node', 'util-linux', 'libcap-ng0', 'ca-certificates']);

/** @param {string} path @returns {any} */
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** What our own packages name as theirs, with the versions of the lock file. @returns {string[]} such as `pg@8.0.0` */
export function librariesOf(from = root) {
  const { packages } = json(join(from, 'package-lock.json'));
  const all = [...readdirSync(join(from, 'packages')).map((name) => `packages/${name}`), 'apps/console'];
  const names = all.flatMap((path) => {
    const { dependencies = {}, optionalDependencies = {} } = json(join(from, path, 'package.json'));
    return Object.keys({ ...dependencies, ...optionalDependencies });
  }).filter((name) => !name.startsWith('@ameen/'));
  return [...new Set(names)].sort().map((name) => `${name}@${packages[`node_modules/${name}`].version}`);
}

/** What is wrong with a list. @param {any} list @param {string} digest @param {readonly string[]} libraries @returns {string[]} */
export function gaps(list, digest, libraries) {
  if (list?.bomFormat !== 'CycloneDX' || !Array.isArray(list.components)) return ['it is no list of CycloneDX'];
  const parts = new Set(list.components.flatMap((/** @type {any} */ { name, version }) => [name, `${name}@${version}`]));
  return [
    ...(list.metadata?.component?.version === digest ? [] : [`it is about ${list.metadata?.component?.version}, and not about ${digest}`]),
    ...[...BASE, ...libraries].filter((part) => !parts.has(part)).map((part) => `${part} is missing`),
  ];
}

await whenStarted(import.meta, () => {
  const [out = ''] = process.argv.slice(2);
  if (out === '') wrong('name a directory');
  mkdirSync(out, { recursive: true });
  const libraries = librariesOf();
  for (const architecture of ARCHITECTURES) {
    const digest = platformDigest(needed('DIGEST'), architecture);
    const text = run('syft', ['--config', join(root, 'tools/release/no-settings.yaml'), `registry:${STAGE}@${digest}`, '--output', 'cyclonedx-json'], { env: { ...process.env, SYFT_REGISTRY_INSECURE_USE_HTTP: 'true', SYFT_CHECK_FOR_APP_UPDATE: 'false' } });
    const missing = gaps(JSON.parse(text), digest, libraries);
    if (missing.length > 0) wrong(`the list for linux/${architecture}: ${missing.join('; ')}`);
    writeFileSync(join(out, `sbom-linux-${architecture}.cdx.json`), text);
    console.log(`linux/${architecture}: ${JSON.parse(text).components.length} parts, among them ${[...BASE, ...libraries].join(', ')}`);
  }
});
