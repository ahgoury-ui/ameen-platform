/** What is a release, and what is missing for one. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, openDoors, openTags, plan } from '../release/plan.mjs';

const guarded = { protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }, { type: 'branch_policy' }], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
const tagsOnly = { branch_policies: [{ name: 'v*', type: 'tag' }] };
const tagRule = { target: 'tag', enforcement: 'active', conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } }, rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }] };
const FACTS = { event: 'push', ref: 'refs/tags/v1.2.3', repository: 'Some-Owner/Platform', run: '7', imageSetting: '', onMain: true, versions: ['1.2.2', '1.2.3', '1.2.3-rc.1', 'nonsense'], environment: guarded as object | undefined, policies: tagsOnly as object | undefined, rulesets: [tagRule] as object[], packKeys: '{ "id": "0123456789abcdef", "keys": [] }' as string | undefined };
const refusal = (over: Partial<typeof FACTS>): string => {
  try {
    return JSON.stringify(plan({ ...FACTS, ...over }));
  } catch (error) {
    return (error as Error).message;
  }
};

test('a tag on main with everything in place is a release, by default at the registry of GitHub, in small letters', () => {
  assert.deepEqual(plan(FACTS), { kind: 'release', version: '1.2.3', image: 'ghcr.io/some-owner/platform', environment: 'release' });
  assert.equal(plan({ ...FACTS, imageSetting: 'registry.example:5000/team/ameen' }).image, 'registry.example:5000/team/ameen');
  assert.equal(plan({ ...FACTS, ref: 'refs/tags/v1.3.0-rc.2' }).version, '1.3.0-rc.2');
});

test('everything that is missing is named at once', () => {
  const said = refusal({ environment: undefined, policies: undefined, rulesets: [], packKeys: undefined, onMain: false });
  for (const what of [/an active rule for tags v\*/, /the environment release/, /pack-keys\.json/, /PACK_KEY/, /the commit of the tag is on main/, /Making a release/]) assert.match(said, what);
});

const MISSING: readonly (readonly [string, Partial<typeof FACTS>, RegExp])[] = [
  ['a tag that is no version', { ref: 'refs/tags/v1.2' }, /a tag such as v1\.2\.3/],
  ['a tag with words for a shell', { ref: 'refs/tags/v1.2.3;id' }, /a tag such as v1\.2\.3/],
  ['a tag with a line in it', { ref: 'refs/tags/v1.2.3\nkind=x' }, /a tag such as v1\.2\.3/],
  ['a tag without its v', { ref: 'refs/tags/x1.2.3' }, /a tag such as v1\.2\.3/],
  ['an older version than there is', { versions: ['1.10.0'] }, /a version after 1\.10\.0/],
  ['a commit that is not on main', { onMain: false }, /on main/],
  ['nobody who must agree', { environment: { ...guarded, protection_rules: [{ type: 'branch_policy' }] } }, /a person who must agree/],
  ['an environment for every branch', { environment: { ...guarded, deployment_branch_policy: null } }, /for tags v\* alone/],
  ['an environment for a branch as well', { policies: { branch_policies: [{ name: 'v*', type: 'tag' }, { name: 'main', type: 'branch' }] } }, /for tags v\* alone/],
  ['an environment for every tag', { policies: { branch_policies: [{ name: '*', type: 'tag' }] } }, /for tags v\* alone/],
  ['no key of the packs', { packKeys: undefined }, /the public half of the release key/],
  ['a private key where the public one belongs', { packKeys: '{ "id": "0123456789abcdef", "keys": [{ "pkcs8": "x" }] }' }, /and nothing else/],
  ['a registry on the machine of the job', { imageSetting: 'localhost:5000/x' }, /a name for the image/],
  ['nobody who may not make the tag', { rulesets: [] }, /restricts making, moving, deleting them/],
  ['Docker Hub, which has no place for the chart', { imageSetting: 'docker.io/org/repo' }, /Docker Hub has names of two parts only/],
  ['Docker Hub by its other name', { imageSetting: 'index.docker.io/org/repo' }, /Docker Hub/],
  ['a name without a registry, which is Docker Hub', { imageSetting: 'org/repo' }, /Docker Hub/],
  ['a name that is none', { imageSetting: 'ghcr.io/x y' }, /a name for the image/],
];
for (const [name, over, says] of MISSING) test(`no release: ${name}`, () => assert.match(refusal(over), says));

test('a rehearsal goes nowhere, whatever is set, and is not started from a tag, where it would be signed with the name of a release', () => {
  const rehearsal = plan({ ...FACTS, event: 'workflow_dispatch', ref: 'refs/heads/any', imageSetting: 'ghcr.io/real/one', environment: undefined, packKeys: undefined, onMain: false });
  assert.deepEqual(rehearsal, { kind: 'rehearsal', version: '0.0.0-rehearsal.7', image: 'localhost:5000/published/ameen-platform', environment: '' });
  assert.match(refusal({ event: 'workflow_dispatch' }), /from a branch, and not from a tag/);
  assert.match(refusal({ event: 'push', ref: 'refs/heads/main' }), /is no release/);
  assert.match(refusal({ event: 'pull_request', ref: 'refs/pull/1/merge' }), /is no release/);
});

test('the environment of a deployment is for main alone', () => {
  assert.deepEqual(openDoors('production', guarded, { branch_policies: [{ name: 'main', type: 'branch' }] }, 'branch'), []);
  assert.match(openDoors('production', guarded, { branch_policies: [{ name: '*', type: 'branch' }] }, 'branch').join(), /main alone/);
  assert.match(openDoors('production', undefined, undefined, 'branch').join(), /the environment production/);
});

test('versions stand in the order of semver', () => {
  const order = ['0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.2.0', '1.10.0'];
  for (const [at, one] of order.entries()) for (const [other, two] of order.entries()) assert.equal(Math.sign(compareVersions(one, two)), Math.sign(at - other), `${one} and ${two}`);
});

test('a rule for tags counts when it is active, is for all tags v*, and restricts making and moving them', () => {
  const { conditions } = tagRule;
  assert.deepEqual(openTags([tagRule]), []);
  assert.deepEqual(openTags([{ ...tagRule, rules: [{ type: 'creation' }] }, { ...tagRule, conditions: { ref_name: { include: ['~ALL'], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }] }]), [], 'two rules together');
  for (const other of [{ enforcement: 'evaluate' }, { enforcement: 'disabled' }, { target: 'branch' }, { conditions: { ref_name: { include: ['refs/tags/v1*'], exclude: [] } } }, { conditions: { ref_name: { ...conditions.ref_name, exclude: ['refs/tags/v9*'] } } }, { conditions: undefined }, { rules: undefined }, { rules: [{ type: 'creation' }, { type: 'deletion' }] }]) assert.match(openTags([{ ...tagRule, ...other }]).join(), /an active rule for tags v\*/, JSON.stringify(other));
});

test('a rehearsal is not started from a branch whose name could be read as a command', () => {
  for (const name of ['x$(id)', 'x`id`', 'x;id', "x'y", 'x"y']) assert.match(refusal({ event: 'workflow_dispatch', ref: `refs/heads/${name}` }), /with a plain name/, name);
});
