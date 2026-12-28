/**
 * Looks for known weaknesses in both images of the release, with grype, and stops where the verdict of
 * tools/release/verdict.mjs says so. First an old package is planted into a copy of this very image: a scan
 * that does not find that one proves nothing about the others.
 * Usage: node tools/release/scan.mjs <directory for the reports>
 *   DIGEST  the index, which is in the registry of this job
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ARCHITECTURES, STAGE, needed, root, run, sha256, show, whenStarted, wrong } from './common.mjs';
import { platformDigest } from './join.mjs';
import { judge } from './verdict.mjs';

/** Old, harmless as nothing runs it, and with a weakness everybody knows: CVE-2019-10744. */
const OLD = Object.freeze({ name: 'lodash', version: '4.17.4' });

const NO_SETTINGS = join(root, 'tools/release/no-settings.yaml');

/** @param {string} digest of the image for one architecture @param {string} out */
function scan(digest, out) {
  // Its settings are none: it would take some from the directory it runs in, which is this checkout, and with them leave things out.
  const text = run('grype', ['--config', NO_SETTINGS, `registry:${STAGE}@${digest}`, '--output', 'json'], { env: { ...process.env, GRYPE_REGISTRY_INSECURE_USE_HTTP: 'true', GRYPE_CHECK_FOR_APP_UPDATE: 'false' } });
  writeFileSync(out, text);
  return JSON.parse(text);
}

/** The image with one layer more, in the registry of this job alone. @param {string} digest @returns {string} its digest */
export function plant(digest) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-planted-'));
  try {
    const at = (/** @type {string} */ name) => join(folder, name);
    const file = `app/node_modules/${OLD.name}/package.json`;
    mkdirSync(dirname(at(`layer/${file}`)), { recursive: true });
    writeFileSync(at(`layer/${file}`), JSON.stringify(OLD));
    run('tar', ['--create', '--file', at('layer.tar'), '--directory', at('layer'), file]);
    const manifest = JSON.parse(run('oras', ['manifest', 'fetch', '--plain-http', `${STAGE}@${digest}`]));
    const config = JSON.parse(run('oras', ['blob', 'fetch', '--plain-http', '--output', '-', `${STAGE}@${manifest.config.digest}`]));
    const layer = `sha256:${sha256(at('layer.tar'))}`;
    config.rootfs.diff_ids.push(layer);
    config.history?.push({ created_by: 'planted' });
    writeFileSync(at('config.json'), JSON.stringify(config));
    const sizeOf = (/** @type {string} */ name) => readFileSync(at(name)).length;
    manifest.layers.push({ mediaType: 'application/vnd.oci.image.layer.v1.tar', digest: layer, size: sizeOf('layer.tar') });
    manifest.config = { ...manifest.config, digest: `sha256:${sha256(at('config.json'))}`, size: sizeOf('config.json') };
    writeFileSync(at('manifest.json'), JSON.stringify(manifest));
    for (const name of ['layer.tar', 'config.json']) run('oras', ['blob', 'push', '--no-tty', '--plain-http', `${STAGE}@sha256:${sha256(at(name))}`, at(name)]);
    run('oras', ['manifest', 'push', '--plain-http', '--media-type', manifest.mediaType, `${STAGE}:planted`, at('manifest.json')]);
    return run('oras', ['resolve', '--plain-http', `${STAGE}:planted`]).trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

await whenStarted(import.meta, () => {
  const [out = ''] = process.argv.slice(2);
  if (out === '') wrong('name a directory for the reports');
  mkdirSync(out, { recursive: true });
  const index = needed('DIGEST');
  const { accepted } = JSON.parse(readFileSync(join(root, 'deploy/release/accepted-weaknesses.json'), 'utf8'));
  const now = new Date();
  run('grype', ['--config', NO_SETTINGS, 'db', 'update']);

  const planted = plant(platformDigest(index, 'amd64'));
  const old = judge(scan(planted, join(out, 'planted.json')), { digest: planted, accepted, now });
  if (!old.stops.some((line) => line.includes(`${OLD.name} ${OLD.version}`))) wrong(`the scan does not find ${OLD.name} ${OLD.version}, which was planted: it proves nothing. It said: ${old.stops.join('; ') || 'nothing'}`);
  show(`A copy of the image with ${OLD.name} ${OLD.version} in it is stopped, as it should be.\n`);

  let stopped = 0;
  for (const architecture of ARCHITECTURES) {
    const digest = platformDigest(index, architecture);
    const { stops, passes } = judge(scan(digest, join(out, `linux-${architecture}.json`)), { digest, accepted, now });
    stopped += stops.length;
    show([`**linux/${architecture}**: ${stops.length} stop the release, ${passes.length} more are known`, '', ...stops.map((line) => `- STOPS: ${line}`), ...passes.map((line) => `- ${line}`), ''].join('\n'));
  }
  if (stopped > 0) wrong('known weaknesses stop this release: bring the corrected version, or accept one by name, with a reason and an end, in deploy/release/accepted-weaknesses.json');
});
