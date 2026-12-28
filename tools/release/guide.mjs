/** The commands of the guide for a release, "Checking a release", as they are written there. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, wrong } from './common.mjs';

const guide = readFileSync(join(root, 'docs/guides/deploy.md'), 'utf8').replaceAll('\r\n', '\n');
export const SECTION = /\n## Checking a release\n([^]*?)\n## /.exec(guide)?.[1] ?? '';
const blocks = [...SECTION.matchAll(/^```\w*\n([^]*?)^```$/gm)].map(([, block = '']) => block);
/** @param {RegExp} words */
const one = (words) => {
  const found = blocks.filter((block) => words.test(block));
  if (found.length !== 1) wrong(`the guide has ${found.length} blocks with ${words}, and not one`);
  return found[0] ?? '';
};

export const STEPS = Object.freeze({ names: one(/^version=/m), download: one(/releases\/download/), check: one(/cosign/), chart: one(/^helm pull/m) });
/** The two words by which cosign is told whom to believe. */
export const IDENTITY = '--certificate-identity "https://github.com/$repository/.github/workflows/release.yml@refs/tags/v$version" --certificate-oidc-issuer https://token.actions.githubusercontent.com';

/**
 * Runs steps in one shell, in the directory with the files of a release.
 * @param {readonly (keyof typeof STEPS)[]} steps
 * @param {{ folder: string, version: string, repository: string, changes?: readonly (readonly [string, string])[] }} options `changes`: words that are others in a rehearsal; each must be there
 */
export function follow(steps, { folder, version, repository, changes = [] }) {
  let text = ['names', ...steps].map((step) => STEPS[/** @type {keyof typeof STEPS} */ (step)]).join('\n');
  for (const [from, to] of [['version=1.2.3', `version=${version}`], ['repository=<owner>/<repository>', `repository=${repository}`], ...changes]) {
    if (!text.includes(from ?? '')) wrong(`the guide does not say ${from}`);
    text = text.replaceAll(from ?? '', () => to ?? '');
  }
  const { status, stdout, stderr, error } = spawnSync('sh', ['-e', '-c', text], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (error) throw error;
  return { status, said: `${stdout}${stderr}` };
}
