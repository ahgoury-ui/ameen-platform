/**
 * What is released, under which name, and whether it may be. Everything that is missing is named at once, before
 * any other job begins.
 * Usage: node tools/release/plan.mjs
 *   from GitHub: GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_RUN_NUMBER, GITHUB_API_URL
 *   GH_TOKEN        to read the settings of the environment and the rules for tags
 *   RELEASE_IMAGE   the name of the image, where it is not ghcr.io/<owner>/<repository>
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hand, needed, root, run, whenStarted, wrong } from './common.mjs';
import { migrationsSince, releaseBefore } from './notes.mjs';

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-([0-9a-z]+(?:\.[0-9a-z]+)*))?$/;
const IMAGE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*(?::\d{2,5})?(?:\/[a-z0-9]+(?:(?:\.|_{1,2}|-+)[a-z0-9]+)*)+$/;

/** Less than 0 when the first version is the older one, as semver has it. @param {string} one @param {string} other */
export function compareVersions(one, other) {
  const [a, b] = [VERSION.exec(one), VERSION.exec(other)];
  if (!a || !b) return wrong(`no versions: ${one}, ${other}`);
  for (const at of [1, 2, 3]) if (a[at] !== b[at]) return Number(a[at]) - Number(b[at]);
  if (a[4] === b[4]) return 0;
  if (a[4] === undefined || b[4] === undefined) return a[4] === undefined ? 1 : -1;
  const [left, right] = [a[4].split('.'), b[4].split('.')];
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const [x, y] = [left[at], right[at]];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [xs, ys] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (xs && ys) return Number(x) - Number(y);
    return xs === ys ? (x < y ? -1 : 1) : xs ? -1 : 1;
  }
  return 0;
}

/**
 * What of the settings that only the owner can make is missing for an environment.
 * @param {string} name @param {any} environment as GitHub says it, or undefined @param {any} policies @param {'tag' | 'branch'} from what may use it
 * @returns {string[]}
 */
export function openDoors(name, environment, policies, from) {
  if (environment === undefined) return [`the environment ${name} (Settings, Environments)`];
  const rules = Array.isArray(environment.protection_rules) ? environment.protection_rules : [];
  const list = Array.isArray(policies?.branch_policies) ? policies.branch_policies : [];
  const reviewed = rules.some((/** @type {any} */ rule) => rule.type === 'required_reviewers' && rule.reviewers?.length > 0);
  const closed = environment.deployment_branch_policy?.custom_branch_policies === true && list.length > 0 && list.every((/** @type {any} */ one) => one.type === from && (from === 'tag' ? /^v/.test(one.name) : one.name === 'main'));
  return [
    ...(reviewed ? [] : [`a person who must agree to the environment ${name} (Required reviewers)`]),
    ...(closed ? [] : [`that the environment ${name} is for ${from === 'tag' ? 'tags v* alone' : 'the branch main alone'} (Deployment branches and tags)`]),
  ];
}

/**
 * Whether nobody but those the owner names may make or move a tag of a release. @param {readonly any[]} rulesets as GitHub says them, one by one @returns {string[]} what is missing
 */
export function openTags(rulesets) {
  const held = new Set(rulesets.filter(({ target, enforcement, conditions }) => {
    const { include = [], exclude = [] } = conditions?.ref_name ?? {};
    return target === 'tag' && enforcement === 'active' && exclude.length === 0 && include.some((/** @type {string} */ one) => ['~ALL', 'refs/tags/*', 'refs/tags/**', 'refs/tags/**/*', 'refs/tags/v*'].includes(one));
  }).flatMap(({ rules = [] }) => rules.map((/** @type {any} */ { type }) => type)));
  const open = [['creation', 'making'], ['update', 'moving'], ['deletion', 'deleting']].filter(([type]) => !held.has(type)).map(([, word]) => word);
  return open.length === 0 ? [] : [`an active rule for tags v* that restricts ${open.join(', ')} them (Settings, Rules): whoever can make such a tag can have anything signed in the name of this repository`];
}

/**
 * @typedef {{ event: string, ref: string, repository: string, run: string, imageSetting: string, onMain: boolean, versions: readonly string[], environment: any, policies: any, rulesets: readonly any[], packKeys: string | undefined }} Facts
 * @param {Facts} facts
 * @returns {{ kind: 'release' | 'rehearsal', version: string, image: string, environment: string }}
 */
export function plan({ event, ref, repository, run: number, imageSetting, onMain, versions, environment, policies, rulesets, packKeys }) {
  if (event === 'workflow_dispatch') {
    // Signed at a tag, a rehearsal would have the very name of the release.
    if (!ref.startsWith('refs/heads/')) wrong('a rehearsal is started from a branch, and not from a tag');
    if (!/^refs\/heads\/[\w./-]+$/.test(ref)) wrong('a rehearsal is started from a branch with a plain name: letters, digits, and . _ / -');
    return { kind: 'rehearsal', version: `0.0.0-rehearsal.${number}`, image: 'localhost:5000/published/ameen-platform', environment: '' };
  }
  if (event !== 'push' || !ref.startsWith('refs/tags/')) wrong(`${event} of ${ref} is no release`);
  const version = ref.slice('refs/tags/v'.length);
  const image = (imageSetting || `ghcr.io/${repository}`).toLowerCase();
  /** @type {string[]} */
  const missing = [];
  if (!ref.startsWith('refs/tags/v') || !VERSION.test(version)) missing.push('a tag such as v1.2.3 or v1.2.3-rc.1');
  else {
    const newer = versions.find((other) => VERSION.test(other) && other !== version && compareVersions(other, version) > 0);
    if (newer !== undefined) missing.push(`a version after ${newer}, which is there already`);
  }
  if (!onMain) missing.push('that the commit of the tag is on main');
  if (!IMAGE.test(image) || image.startsWith('localhost')) missing.push(`a name for the image that a registry takes (the variable RELEASE_IMAGE), and not ${JSON.stringify(image)}`);
  // The chart goes one part deeper, to <image>/ameen, which Docker Hub has no place for. A name without a registry means that one, too.
  else if (!/^[^/]*[.:]/.test(image) || /^(?:[\w-]+\.)*docker\.(?:io|com)(?::\d+)?\//.test(image)) missing.push(`a registry, in RELEASE_IMAGE, that takes the chart as ${image}/ameen: Docker Hub has names of two parts only`);
  missing.push(...openDoors('release', environment, policies, 'tag'), ...openTags(rulesets));
  if (packKeys === undefined) missing.push('the public half of the release key in deploy/release/pack-keys.json (npm run make:pack-key). The private half is the secret PACK_KEY of the environment release');
  else if (!/"id"\s*:\s*"[0-9a-f]{16}"/.test(packKeys) || /pkcs8/.test(packKeys)) missing.push('in deploy/release/pack-keys.json the public half as npm run make:pack-key writes it, and nothing else');
  if (missing.length > 0) wrong(`this release is not made. Missing:\n- ${missing.join('\n- ')}\nHow: docs/guides/deploy.md, "Making a release"`);
  return { kind: 'release', version, image, environment: 'release' };
}

/** What GitHub says, or undefined where it says there is none. @param {string} path */
export async function ask(path) {
  const answer = await fetch(`${needed('GITHUB_API_URL')}/repos/${needed('GITHUB_REPOSITORY')}/${path}`, { headers: { authorization: `Bearer ${needed('GH_TOKEN')}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
  if (answer.status === 404) return undefined;
  if (!answer.ok) wrong(`GitHub does not say ${path}: ${answer.status}`);
  return answer.json();
}

await whenStarted(import.meta, async () => {
  const [event, sha] = [needed('GITHUB_EVENT_NAME'), needed('GITHUB_SHA')];
  const release = event === 'push';
  const keys = join(root, 'deploy/release/pack-keys.json');
  const onMain = spawnSync('git', ['merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'], { cwd: root }).status === 0;
  const versions = run('git', ['tag', '--list', 'v*'], { cwd: root }).split('\n').filter((tag) => tag !== '').map((tag) => tag.slice(1));
  const environment = release ? await ask('environments/release') : undefined;
  const policies = environment ? await ask('environments/release/deployment-branch-policies') : undefined;
  const names = /** @type {any[]} */ (release ? ((await ask('rulesets?targets=tag&per_page=100')) ?? []) : []);
  const rulesets = (await Promise.all(names.map(({ id }) => ask(`rulesets/${id}`)))).filter((one) => one !== undefined);
  const { kind, version, image, environment: door } = plan({ event, ref: needed('GITHUB_REF'), repository: needed('GITHUB_REPOSITORY'), run: needed('GITHUB_RUN_NUMBER'), imageSetting: process.env['RELEASE_IMAGE'] ?? '', onMain, versions, environment, policies, rulesets, packKeys: existsSync(keys) ? readFileSync(keys, 'utf8') : undefined });
  // Found out now, and not after half an hour.
  const migrations = migrationsSince(releaseBefore(sha), sha);
  console.log(`changes of the schema: ${migrations.map(({ version: name, phase }) => `${name} (${phase})`).join(', ') || 'none'}`);
  hand('kind', kind);
  hand('version', version);
  hand('image', image);
  hand('environment', door);
});
