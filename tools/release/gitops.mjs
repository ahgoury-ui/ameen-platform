/**
 * Proposes a release to a GitOps repository: one commit on a branch of its own that puts the chart of the release
 * in the place of the one before, and a request to merge it. The chart names its image by the digest and holds the
 * public keys of its packs, so the three cannot come apart. It never writes to the branch the clusters follow.
 * Usage: node tools/release/gitops.mjs --repository <address or owner/name> --path <directory in it> --release <directory of the release> --version <1.2.3> [--base main]
 *   GH_TOKEN  may push a branch and open a pull request there. Elsewhere than at GitHub the branch is pushed and named
 */
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { holdKeys } from './chart.mjs';
import { DIGEST, run, whenStarted, wrong } from './common.mjs';

/** Asks GitHub for the pull request. @param {{ repository: string, base: string, branch: string, title: string, body: string }} request */
function atGitHub({ repository, base, branch, title, body }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) return `the branch ${branch} is pushed: open the request to merge it into ${base}`;
  return run('gh', ['pr', 'create', '--repo', repository, '--base', base, '--head', branch, '--title', title, '--body', body]).trim();
}

/**
 * @param {{ repository: string, path: string, release: string, version: string, base?: string, open?: typeof atGitHub }} options `release`: the directory of the guide with IMAGE, pack-keys.json and the chart. `open`: asks for the merge
 * @returns {string} what became of it
 */
export function propose({ repository, path, release, version, base = 'main', open = atGitHub }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/.test(version)) wrong(`no version: ${version}`);
  if (!/^[\w][\w./-]*$/.test(base)) wrong(`no branch: ${base}`);
  if (!/^\w[\w.-]*(?:\/\w[\w.-]*)*$/.test(path)) wrong(`no directory: ${path}`);
  const [image, chart] = [readFileSync(join(release, 'IMAGE'), 'utf8').trim(), join(release, 'deploy/helm/ameen')];
  if (!DIGEST.test(image.split('@')[1] ?? '') || !readFileSync(join(chart, 'Chart.yaml'), 'utf8').replaceAll('\r\n', '\n').includes(`\n  ameen/image-digest: ${image.split('@')[1]}\n`)) wrong(`the chart in ${release} is not for ${image}`);
  const own = /^[\w.-]+\/[\w.-]+$/.test(repository) && !existsSync(repository);
  const [address, branch, folder] = [own ? `https://github.com/${repository}.git` : repository, `ameen-${version}`, mkdtempSync(join(tmpdir(), 'ameen-gitops-'))];
  // The token is read by gh from the environment, and stands on no command line.
  const git = (/** @type {string[]} */ ...args) => run('git', [...(own ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : []), '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=ameen release', '-c', 'user.email=release@ameen.invalid', ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  try {
    git('clone', '--quiet', '--depth', '1', '--branch', base, '--', address, folder);
    const place = join(folder, path);
    // A link in the repository could lead anywhere on this machine; and only a chart of ours is replaced.
    const looks = path.split('/').map((_, at, parts) => lstatSync(join(folder, ...parts.slice(0, at + 1)), { throwIfNoEntry: false }));
    const first = looks.at(-1) === undefined;
    const isOurs = looks.every((one) => one === undefined || one.isDirectory()) && (first || (existsSync(join(place, 'Chart.yaml')) && /^name: ameen\r?$/m.test(readFileSync(join(place, 'Chart.yaml'), 'utf8'))));
    if (!isOurs) wrong(`${path} in the repository is something else than a chart of ours, and is left as it is`);
    rmSync(place, { recursive: true, force: true });
    cpSync(chart, place, { recursive: true });
    holdKeys(place, readFileSync(join(release, 'pack-keys.json'), 'utf8'));
    git('-C', folder, 'add', '--all', '--force', '--', path);
    if (git('-C', folder, 'diff', '--cached', '--name-only').trim() === '') return `${base} has this chart already: nothing to propose`;
    git('-C', folder, 'checkout', '--quiet', '-b', branch);
    git('-C', folder, 'commit', '--quiet', '--message', `ameen ${version}\n\n${image}`);
    // Not over a branch that is there: somebody may have worked on it.
    git('-C', folder, 'push', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`);
    return open({ repository, base, branch, title: `ameen ${version}`, body: `${first ? `**The first chart in ${path}.** Nothing was there. Is it the directory you meant?\n\n` : ''}The chart of release ${version} with its image and the public keys of its packs, checked against the signatures:\n\n    ${image}\n\nLook at the changes of the schema in the notes of the release before you merge, and at packKeys: another key needs a reason.` });
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

await whenStarted(import.meta, () => {
  const { values: { repository, path, release, version, base } } = parseArgs({ options: { repository: { type: 'string' }, path: { type: 'string' }, release: { type: 'string' }, version: { type: 'string' }, base: { type: 'string' } } });
  if (!repository || !path || !release || !version) wrong('--repository, --path, --release and --version are needed');
  console.log(propose({ repository, path, release, version, ...(base ? { base } : {}) }));
});
