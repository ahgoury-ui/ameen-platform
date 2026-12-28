/**
 * Makes one image of the two that were built, each on a machine of its kind: an index that names both. Its
 * digest is what is tried, scanned, signed and published from here on.
 * Usage: node tools/release/join.mjs <directory with amd64.tar and arm64.tar> <empty directory for the image>
 *   DIGEST_AMD64, DIGEST_ARM64  what the builds said they made
 *   VERSION, REVISION, SOURCE   written into the index
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHITECTURES, DIGEST, STAGE, fresh, hand, isLocal, needed, run, whenStarted, wrong } from './common.mjs';

/** The digest of the image in a directory, or an error where it is not the one that is meant. @param {string} layout @param {string} expected */
export function checkLayout(layout, expected) {
  if (!DIGEST.test(expected)) wrong(`no digest: ${expected}`);
  const found = run('oras', ['resolve', '--oci-layout', `${layout}@${expected}`]).trim();
  if (found !== expected) wrong(`${layout} holds ${found}, and not ${expected}`);
}

/** Puts an image and what is attached to it into the registry of this job. @param {string} layout @param {string} digest */
export function load(layout, digest) {
  if (!isLocal(STAGE)) wrong(`${STAGE} is not the registry of this job`);
  checkLayout(layout, digest);
  run('oras', ['cp', '--recursive', '--no-tty', '--from-oci-layout', '--to-plain-http', `${layout}@${digest}`, `${STAGE}:release`]);
  const found = run('oras', ['resolve', '--plain-http', `${STAGE}:release`]).trim();
  if (found !== digest) wrong(`the registry holds ${found}, and not ${digest}`);
  console.log(`${STAGE}@${digest} is in the registry of this job`);
}

/** The digest of the image for one architecture. @param {string} digest of the index @param {string} architecture */
export function platformDigest(digest, architecture) {
  const { manifests } = JSON.parse(run('oras', ['manifest', 'fetch', '--plain-http', `${STAGE}@${digest}`]));
  const found = manifests.filter((/** @type {any} */ { platform }) => platform?.os === 'linux' && platform?.architecture === architecture);
  if (found.length !== 1 || manifests.length !== ARCHITECTURES.length) wrong(`the index does not have one image for linux/${architecture}, and two in all`);
  return String(found[0].digest);
}

await whenStarted(import.meta, () => {
  const [from = '', out = ''] = process.argv.slice(2);
  if (from === 'load') return load(out, needed('DIGEST'));
  fresh(out);
  for (const architecture of ARCHITECTURES) {
    const [expected, parts] = [needed(`DIGEST_${architecture.toUpperCase()}`), fresh(join(from, architecture))];
    run('tar', ['--extract', '--file', join(from, `${architecture}.tar`), '--directory', parts, '--no-same-owner']);
    checkLayout(parts, expected);
    // What is said of an image is in it: an arm64 that was built on the wrong machine is noticed here.
    const { config } = JSON.parse(run('oras', ['manifest', 'fetch', '--oci-layout', `${parts}@${expected}`]));
    const made = JSON.parse(readFileSync(join(parts, 'blobs/sha256', String(config.digest).slice(7)), 'utf8'));
    if (made.architecture !== architecture || made.os !== 'linux') wrong(`${architecture}.tar is an image for ${made.os}/${made.architecture}`);
    run('oras', ['cp', '--no-tty', '--from-oci-layout', '--to-oci-layout', `${parts}@${expected}`, `${out}:${architecture}`]);
  }
  const notes = Object.entries({ version: needed('VERSION'), revision: needed('REVISION'), source: needed('SOURCE') }).flatMap(([name, value]) => ['--annotation', `org.opencontainers.image.${name}=${value}`]);
  run('oras', ['manifest', 'index', 'create', '--oci-layout', ...notes, `${out}:release`, ...ARCHITECTURES]);
  hand('digest', run('oras', ['resolve', '--oci-layout', `${out}:release`]).trim());
});
