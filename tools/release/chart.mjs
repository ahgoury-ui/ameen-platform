/** The chart of a release: the one of the repository, with the version and with the image, by its digest, in it. */
import { appendFileSync, cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIGEST, root, run, wrong } from './common.mjs';

/** @param {string} text @param {RegExp} pattern @param {string} to */
function once(text, pattern, to) {
  const found = text.match(new RegExp(pattern, 'gm'))?.length;
  if (found !== 1) wrong(`the chart has ${found ?? 0} lines like ${pattern.source}, and not one`);
  return text.replace(new RegExp(pattern, 'm'), to);
}

/**
 * Writes the chart into an empty directory, as a customer gets it.
 * @param {string} out @param {{ version: string, image: string, digest: string }} release
 */
export function writeChart(out, { version, image, digest }) {
  if (!DIGEST.test(digest)) wrong(`no digest: ${digest}`);
  cpSync(join(root, 'deploy/helm/ameen'), out, { recursive: true });
  const [chart, values] = [join(out, 'Chart.yaml'), join(out, 'values.yaml')];
  writeFileSync(chart, once(once(readFileSync(chart, 'utf8'), /^version: \S+$/, `version: ${version}`), /^appVersion: "\S+"$/, `appVersion: "${version}"`));
  // Values that name another image are refused by the chart (templates/_check.tpl).
  appendFileSync(chart, `annotations:\n  ameen/image-digest: ${digest}\n`);
  writeFileSync(values, once(once(readFileSync(values, 'utf8'), /^  name: ""  .*$/, `  name: ${image}`), /^  digest: ""  .*$/, `  digest: ${digest}`));
}

/** Writes the public keys of the packs into a chart, for whoever follows a directory and gives Helm no file. @param {string} chart a directory @param {string} keys JSON */
export function holdKeys(chart, keys) {
  const values = join(chart, 'values.yaml');
  writeFileSync(values, once(readFileSync(values, 'utf8'), /^packKeys: ""  .*$/, `packKeys: ${JSON.stringify(JSON.stringify(JSON.parse(keys)))}`));
}

/** @param {string} chart @param {string} out a directory @returns {string} the path of the package */
export function packChart(chart, out) {
  run('helm', ['package', chart, '--destination', out]);
  const found = readdirSync(out).filter((name) => name.endsWith('.tgz'));
  if (found.length !== 1) wrong(`${out} has ${found.length} packages`);
  return join(out, found[0] ?? '');
}
