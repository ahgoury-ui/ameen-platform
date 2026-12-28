/**
 * Proposes a release to a GitOps repository: one commit on a branch of its own that names the new image in a
 * file of values, and a request to merge it. It never writes to the branch the clusters follow.
 * Usage: node tools/release/gitops.mjs --repository <address or owner/name> --file <path in it> --image <name@sha256:…> --version <1.2.3> [--base main]
 *   GH_TOKEN  may push a branch and open a pull request there. Elsewhere than at GitHub the branch is pushed and named
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { DIGEST, run, whenStarted, wrong } from './common.mjs';

/**
 * The values with another image. Only the lines `name` and `digest` right below the first level's `image:` are
 * touched, so comments and order stay as somebody wrote them.
 * @param {string} text @param {string} image @returns {string}
 */
export function nameImage(text, image) {
  const [name = '', digest = ''] = image.split('@');
  if (!DIGEST.test(digest) || !/^[a-z0-9][a-z0-9./:_-]*$/.test(name)) wrong(`not an image with its digest: ${image}`);
  const lines = text.split('\n');
  const starts = lines.flatMap((line, at) => (/^image:\s*(?:#.*)?\r?$/.test(line) ? [at] : []));
  if (starts.length !== 1) wrong(`the file has ${starts.length} blocks "image:" at its first level, and not one`);
  const start = Number(starts[0]);
  const after = lines.findIndex((line, at) => at > start && /^[^\s#]/.test(line));
  const end = after < 0 ? lines.length : after;
  for (const [key, value] of [['name', name], ['digest', digest]]) {
    const found = lines.flatMap((line, at) => (at > start && at < end && new RegExp(`^\\s+${key}:\\s`).test(line) ? [at] : []));
    if (found.length !== 1) wrong(`the block "image:" has ${found.length} lines "${key}:", and not one`);
    const at = Number(found[0]);
    lines[at] = (lines[at] ?? '').replace(/^(\s+\w+:\s+)(?:"[^"]*"|'[^']*'|[^\s#]+)/, (_, before) => `${before}${value}`);
  }
  if (lines.slice(start, end).some((line) => /^\s+acceptTag:\s+(?!""|'')[^\s#]/.test(line))) wrong('the file names the image by a tag as well (acceptTag): take that out first');
  return lines.join('\n');
}

/** Asks GitHub for the pull request. @param {{ repository: string, base: string, branch: string, title: string, body: string }} request */
function atGitHub({ repository, base, branch, title, body }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) return `the branch ${branch} is pushed: open the request to merge it into ${base}`;
  return run('gh', ['pr', 'create', '--repo', repository, '--base', base, '--head', branch, '--title', title, '--body', body]).trim();
}

/**
 * @param {{ repository: string, file: string, image: string, version: string, base?: string, open?: typeof atGitHub }} options `open`: asks for the merge
 * @returns {string} what became of it
 */
export function propose({ repository, file, image, version, base = 'main', open = atGitHub }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/.test(version)) wrong(`no version: ${version}`);
  if (!/^[\w][\w./-]*$/.test(base)) wrong(`no branch: ${base}`);
  const own = /^[\w.-]+\/[\w.-]+$/.test(repository) && !existsSync(repository);
  const [address, branch, folder] = [own ? `https://github.com/${repository}.git` : repository, `ameen-${version}`, mkdtempSync(join(tmpdir(), 'ameen-gitops-'))];
  // The token is read by gh from the environment, and stands on no command line.
  const git = (/** @type {string[]} */ ...args) => run('git', [...(own ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : []), '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=ameen release', '-c', 'user.email=release@ameen.invalid', ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  try {
    git('clone', '--quiet', '--depth', '1', '--branch', base, '--', address, folder);
    const path = join(folder, file);
    // A link in the repository could lead anywhere on this machine.
    const inside = existsSync(path) ? relative(realpathSync(folder), realpathSync(path)) : '..';
    if (inside.startsWith('..') || isAbsolute(inside) || /^\.git(?:[\\/]|$)/.test(inside)) wrong(`the repository has no file ${file}`);
    const before = readFileSync(path, 'utf8');
    const after = nameImage(before, image);
    if (after === before) return `${base} names ${image} already: nothing to propose`;
    writeFileSync(path, after);
    git('-C', folder, 'checkout', '--quiet', '-b', branch);
    git('-C', folder, 'commit', '--quiet', '--message', `ameen ${version}\n\n${image}`, '--', file);
    // Not over a branch that is there: somebody may have worked on it.
    git('-C', folder, 'push', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`);
    return open({ repository, base, branch, title: `ameen ${version}`, body: `The image of release ${version}, checked against its signature:\n\n    ${image}\n\nLook at the changes of the schema in the notes of the release before you merge.` });
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

await whenStarted(import.meta, () => {
  const { values: { repository, file, image, version, base } } = parseArgs({ options: { repository: { type: 'string' }, file: { type: 'string' }, image: { type: 'string' }, version: { type: 'string' }, base: { type: 'string' } } });
  if (!repository || !file || !image || !version) wrong('--repository, --file, --image and --version are needed');
  console.log(propose({ repository, file, image, version, ...(base ? { base } : {}) }));
});
