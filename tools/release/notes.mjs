/** The notes of a release, out of the repository alone: what was merged, and which changes of the schema come with it. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { root, run, wrong } from './common.mjs';

const MIGRATIONS = 'packages/store/migrations';

/** Text of a commit, as text: no link, no mark, and nobody is told by an `@`. @param {string} text */
export const plain = (text) => text.replaceAll(/[\\`*_{}[\]<>()#+!|~]/g, '\\$&').replaceAll('@', '@\u200b').replaceAll('://', ':\u200b//').trim();

/** The release before this commit, or nothing at the first one. @param {string} revision @param {string} at */
export function releaseBefore(revision, at = root) {
  // Its parents, so that the tag of this very release is not the one before it.
  const tags = run('git', ['tag', '--list', 'v*', '--merged', revision, '--no-contains', revision, '--sort=-version:refname'], { cwd: at }).split('\n').filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  return tags[0];
}

/**
 * The migrations that came since a release, by database. One of before that was changed or is gone stops the release:
 * databases that have it would refuse the new one.
 * @param {string | undefined} before @param {string} revision @param {string} at
 */
export function migrationsSince(before, revision, at = root) {
  if (before !== undefined) {
    const touched = run('git', ['diff', '--name-status', '--no-renames', '--diff-filter=MD', before, revision, '--', MIGRATIONS], { cwd: at }).trim();
    if (touched !== '') wrong(`a migration of ${before} was changed or removed, which no database that has it accepts: ${touched.replaceAll(/\s+/g, ' ')}`);
  }
  const known = new Set(before === undefined ? [] : run('git', ['ls-tree', '-r', '--name-only', before, '--', `${MIGRATIONS}/postgres`], { cwd: at }).split('\n').map((path) => path.split('/').at(-1)));
  return readdirSync(join(at, MIGRATIONS, 'postgres')).filter((name) => name.endsWith('.sql') && !known.has(name)).sort().map((name) => {
    const phase = /^-- phase: (expand|contract)\r?\n/.exec(readFileSync(join(at, MIGRATIONS, 'postgres', name), 'utf8'))?.[1] ?? wrong(`${name} does not say its phase`);
    return { version: name.replace('.sql', ''), phase };
  });
}

/** @param {{ version: string, image: string, chart: string, revision: string, at?: string }} release */
export function notesOf({ version, image, chart, revision, at = root }) {
  const before = releaseBefore(revision, at);
  const range = before === undefined ? revision : `${before}..${revision}`;
  const merged = run('git', ['log', '--first-parent', '--format=%h %s', range], { cwd: at }).split('\n').filter((line) => line !== '');
  const migrations = migrationsSince(before, revision, at);
  const contracts = migrations.some(({ phase }) => phase === 'contract');
  return [
    `# ${version}`, '',
    `Commit ${revision}. ${before === undefined ? 'The first release.' : `The release before is ${before}.`}`, '',
    '```', image, chart, '```', '',
    'How to check both before an installation: `docs/guides/deploy.md`, "Checking a release".', '',
    '## Changes of the schema', '',
    ...(migrations.length === 0 ? ['None.'] : migrations.map(({ version: name, phase }) => `- \`${name}\` (${phase})`)), '',
    ...(before === undefined ? [] : [contracts
      ? `**One of them removes something.** Bring ${before} everywhere first, and let no older node run. This release cannot wait beside another one (blue and green); a rolling update brings it.`
      : `The release before runs with them, so the way back to ${before} is open, and this release can wait beside it (blue and green).`, '']),
    '## Since then', '',
    ...merged.slice(0, 200).map((line) => `- ${plain(line)}`),
    ...(merged.length > 200 ? [`- and ${merged.length - 200} more`] : []), '',
  ].join('\n');
}
