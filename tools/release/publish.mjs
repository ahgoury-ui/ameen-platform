/**
 * Copies what was signed to where customers get it, checks it there with the commands of the guide, and only
 * then gives it the name of the version. What has a version already is never changed.
 * Usage: node tools/release/publish.mjs <directory that sign.mjs made>
 *   DIGEST, VERSION, IMAGE_NAME, GITHUB_REPOSITORY
 *   KIND=release | rehearsal   a rehearsal goes to a registry of this machine and nowhere else, and also tries
 *                              what a customer must notice
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STAGE, isLocal, needed, run, whenStarted, wrong } from './common.mjs';
import { IDENTITY, follow } from './guide.mjs';
import { load, platformDigest } from './join.mjs';
import { plant } from './scan.mjs';
import { makeKey } from './sign.mjs';

/** The digest a name has at the registry, or nothing where the registry says there is none. Any other answer is an error. @param {string} name */
function digestOf(name) {
  const { status, stdout, stderr } = spawnSync('oras', ['resolve', ...(isLocal(name) ? ['--plain-http'] : []), name], { encoding: 'utf8' });
  if (status === 0) return stdout.trim();
  return /not found/i.test(stderr) ? undefined : wrong(`the registry does not say what ${name} is: ${stderr.trim()}`);
}

/** @param {string} layout @param {string} name of the image or the chart @param {string} digest */
function copy(layout, name, digest) {
  run('oras', ['cp', '--recursive', '--no-tty', '--from-oci-layout', ...(isLocal(name) ? ['--to-plain-http'] : []), `${layout}@${digest}`, name]);
  const found = digestOf(`${name}@${digest}`);
  if (found !== digest) wrong(`${name} has ${found}, and not ${digest}`);
}

/** The words of the guide that are others for a rehearsal: whom to believe, and a registry without TLS. @param {string} signed @param {string} ref @returns {[string, string][]} */
function changesFor(signed, ref) {
  const key = join(signed, 'rehearsal.pub');
  if (existsSync(key)) return [[IDENTITY, `--key '${key}' --rekor-threshold=0`]];
  return ref.startsWith('refs/tags/') ? [] : [['@refs/tags/v$version', `@${ref}`]];
}

/** What a customer must notice. @param {{ folder: string, signed: string, version: string, repository: string, image: string, digest: string, changes: [string, string][] }} at */
function refusals({ folder, signed, version, repository, image, digest, changes }) {
  const work = mkdtempSync(join(tmpdir(), 'ameen-refused-'));
  /** The commands again, on files in which one thing is another. @param {string} name @param {(files: string) => void} change @param {[string, string][]} words @param {RegExp} says */
  const refused = (name, change, words, says) => {
    const files = join(work, name.replaceAll(/\W+/g, '-'));
    cpSync(folder, files, { recursive: true });
    change(files);
    const { status, said } = follow(['check'], { folder: files, version, repository, changes: words });
    if (status === 0 || !says.test(said)) wrong(`not refused: ${name}. It ended with ${status} and said ${said.slice(-2000)}`);
    console.log(`refused, as it must be: ${name}`);
  };
  try {
    const none = () => undefined;
    refused('a file of the release that was changed', (files) => writeFileSync(join(files, 'pack-keys.json'), '{"keys":[]}'), changes, /pack-keys\.json: FAILED/);
    refused('sums that were written anew', (files) => writeFileSync(join(files, 'SHA256SUMS'), readFileSync(join(files, 'SHA256SUMS'), 'utf8').replace(/^./, (char) => (char === '0' ? '1' : '0'))), changes, /[Ee]rror/);

    // The registry of this job is the one of the rehearsal, under another name: an image with one more layer, which nobody signed.
    load(join(signed, 'image'), digest);
    const changed = plant(platformDigest(digest, 'amd64'));
    /** @type {[string, string][]} */
    const other = [...changes, ['image=$(cat IMAGE)', `image='${STAGE}@${changed}'`]];
    refused('an image that was changed', none, other, /no (?:matching )?(?:signatures|attestations)|no signatures found/i);
    const foreign = makeKey(work, 'foreign');
    run('cosign', ['sign', '--yes', ...foreign, `${STAGE}@${changed}`], { env: { ...process.env, COSIGN_PASSWORD: '' } });
    refused('an image that somebody else signed', none, other, /[Ee]rror/);
    // The image is the right one, and only the signer is not whom the customer names.
    refused('a signer that is not this release', none, existsSync(join(signed, 'rehearsal.pub')) ? [[IDENTITY, `--key '${join(work, 'foreign.pub')}' --rekor-threshold=0`]] : [], /[Ee]rror/);
    console.log(`${image}@${digest} stands`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

await whenStarted(import.meta, () => {
  const [signed = ''] = process.argv.slice(2);
  const [digest, version, image, kind, repository] = [needed('DIGEST'), needed('VERSION'), needed('IMAGE_NAME'), needed('KIND'), needed('GITHUB_REPOSITORY')];
  if (!['release', 'rehearsal'].includes(kind) || (kind === 'rehearsal') !== isLocal(image)) wrong(`a ${kind} does not go to ${image}`);
  const folder = join(signed, 'files');
  if (kind === 'release' && existsSync(join(signed, 'rehearsal.pub'))) wrong('this was signed for a rehearsal');
  const chart = readFileSync(join(folder, 'CHART'), 'utf8').trim();
  const [chartName = '', chartDigest = ''] = chart.split('@');
  if (readFileSync(join(folder, 'IMAGE'), 'utf8').trim() !== `${image}@${digest}` || chartName !== `${image}/ameen`) wrong('the files of the release name something else');

  /** @type {[string, string, string][]} */
  const all = [[join(signed, 'image'), image, digest], [join(signed, 'chart'), chartName, chartDigest]];
  for (const one of all) copy(...one);
  const changes = changesFor(signed, needed('GITHUB_REF'));
  const { status, said } = follow(['check'], { folder, version, repository, changes });
  if (status !== 0) wrong(`the commands of the guide refuse this release: ${said}`);
  console.log(said);
  const pulled = mkdtempSync(join(tmpdir(), 'ameen-pulled-'));
  cpSync(folder, pulled, { recursive: true });
  const got = follow(['chart'], { folder: pulled, version, repository, changes: isLocal(image) ? [['helm pull ', 'helm pull --plain-http ']] : [] });
  const values = got.status === 0 ? readFileSync(join(pulled, 'deploy/helm/ameen/values.yaml'), 'utf8') : '';
  if (!values.includes(`\n  name: ${image}\n  digest: ${digest}\n`)) wrong(`the chart that a customer gets does not name this image: ${got.said}`);
  rmSync(pulled, { recursive: true, force: true });
  if (kind === 'rehearsal') refusals({ folder, signed, version, repository, image, digest, changes });

  const there = all.map(([, name, own]) => /** @type {const} */ ([name, own, digestOf(`${name}:${version}`)]));
  for (const [name, own, found] of there) if (found !== undefined && found !== own) wrong(`${name}:${version} is there already, and is ${found}. A version is never changed: make a new one`);
  for (const [name, own, found] of there) if (found === undefined) run('oras', ['tag', ...(isLocal(name) ? ['--plain-http'] : []), `${name}@${own}`, version]);
  console.log(`published: ${image}:${version} is ${digest}, ${chartName}:${version} is ${chartDigest}`);
});
