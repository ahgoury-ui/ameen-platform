/** What every workflow keeps to (decision 0105), with a breach of each rule planted into the real ones. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAY_KNOW, MAY_WRITE, breachesOfWorkflow } from '../lib/workflow-rules.mjs';
import { readWorkflow } from '../lib/workflow-yaml.mjs';
import { repoRoot } from './helpers.js';

const DIRECTORY = join(repoRoot, '.github/workflows');
const FILES = readdirSync(DIRECTORY);
const textOf = (file: string): string => readFileSync(join(DIRECTORY, file), 'utf8').replaceAll('\r\n', '\n');
const breaches = (file: string, text: string): string => breachesOfWorkflow(file, readWorkflow(text)).join('\n');

test('no workflow of this repository breaks a rule, and there is nothing else beside them that GitHub would run', () => {
  assert.deepEqual([...FILES].sort(), ['deploy.yml', 'release.yml', 'verify.yml']);
  assert.deepEqual(readdirSync(join(repoRoot, '.github')), ['workflows']);
  for (const file of FILES) assert.equal(breaches(file, textOf(file)), '');
});

test('every job that may write or know a secret is there, and holds one such right and not two', () => {
  const jobs = Object.fromEntries(FILES.map((file) => [file, (readWorkflow(textOf(file)) as Record<string, any>)['jobs']]));
  for (const id of [...Object.keys(MAY_WRITE), ...MAY_KNOW]) {
    const [file = '', name = ''] = id.split('/');
    assert.ok(jobs[file]?.[name], `${id} is on a list and is no job`);
  }
  for (const [id, rights] of Object.entries(MAY_WRITE)) assert.equal(rights.length, 1, id);
  assert.ok(!MAY_KNOW.includes('release.yml/sign'), 'whoever signs has no password of a registry');
});

/** Each: a file, words in it that are there, others in their place, and what is said then. */
const PLANTED: readonly (readonly [string, string, string, RegExp])[] = [
  ['verify.yml', '  pull_request:\n', '  pull_request_target:\n', /started by pull_request_target/],
  ['verify.yml', '  pull_request:\n', '  workflow_run:\n    workflows: [verify]\n', /started by workflow_run/],
  ['verify.yml', '  pull_request:\n', '  issue_comment:\n', /started by issue_comment/],
  ['verify.yml', 'permissions:\n  contents: read\n\n', '', /does not begin with rights to read only/],
  ['verify.yml', 'permissions:\n  contents: read\n', 'permissions: write-all\n', /does not begin with rights to read only/],
  ['verify.yml', 'permissions:\n  contents: read\n', 'permissions: read-all\n', /does not begin with rights to read only/],
  ['verify.yml', '  browser:\n', '  browser:\n    permissions: { contents: write }\n', /browser may write: contents\n(.*\n)*.*where a pull request starts it/],
  ['verify.yml', '  browser:\n', '  browser:\n    permissions: { id-token: write }\n', /browser may write: id-token/],
  ['verify.yml', '          REQUIRE_BROWSER: "1"\n', '          REQUIRE_BROWSER: ${{ secrets.X }}\n', /browser is given a secret\n/],
  ['verify.yml', 'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0', 'actions/setup-node@v5', /setup-node@v5, which is not a commit/],
  ['verify.yml', 'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0', 'docker://alpine:3', /docker:\/\/alpine:3, which is not a commit/],
  ['verify.yml', '          persist-credentials: false\n', '          show-progress: false\n', /leaves the token/],
  ['verify.yml', '      - run: npm ci\n', '      - run: echo ${{ github.head_ref }}\n', /\$\{\{ \}\} in a script/],
  ['verify.yml', '      - run: npm ci\n', '      - run: curl -L https://example.org/x | sh\n', /fetches without a checksum/],
  ['verify.yml', ' 6129359f4e1f3848a5572ccb0b26cf28b8ca08cef38c95a765b2f64a2c961a2f\n', '\n', /fetches without a checksum: fetch kubectl/],
  ['verify.yml', ' && echo "$3  $1" | sha256sum --check;', ';', /fetches without a checksum: fetch\(\)/],
  ['verify.yml', '      - run: npm ci\n', '      - run: npx somebody\n', /installs what no list of ours names/],
  ['verify.yml', '      - run: npm run verify\n', '      - run: npm run verify || true\n', /goes on after a failure/],
  ['verify.yml', '      - run: npm run verify\n', '      - run: npm run verify\n        continue-on-error: true\n', /goes on after a failure/],
  ['verify.yml', '    runs-on: ubuntu-latest\n    timeout-minutes: 30\n', '    runs-on: self-hosted\n    timeout-minutes: 30\n', /runs on self-hosted/],
  ['verify.yml', '    timeout-minutes: 30\n', '', /no end within 30 minutes/],
  ['verify.yml', 'pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061', 'pgvector:pg17', /is not named by its digest/],
  ['release.yml', '    tags: ["v*"]\n', '    tags: ["v*"]\n    branches: [main]\n', /started by more than a tag/],
  ['release.yml', '  workflow_dispatch:\n', '  pull_request:\n  workflow_dispatch:\n', /sign may write where a pull request starts it/],
  ['release.yml', '      id-token: write\n', '      id-token: write\n      packages: write\n', /sign may write: packages/],
  ['release.yml', '      packages: write\n', '      packages: write\n      id-token: write\n', /publish may write: id-token/],
  ['release.yml', '    environment: ${{ needs.plan.outputs.environment }}\n    outputs:\n', '    outputs:\n', /packs is given a secret without an environment/],
  ['release.yml', 'env:\n  STAGE: localhost:5000/release\n', 'env:\n  STAGE: ${{ secrets.STAGE }}\n', /gives a secret to all jobs/],
  ['release.yml', '      DIGEST: ${{ needs.join.outputs.digest }}\n    steps:\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0\n        with:\n          persist-credentials: false\n      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: signed\n', '      DIGEST: ${{ secrets.X }}\n    steps:\n      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: signed\n', /gives a secret to all of its steps/],
  ['release.yml', '    uses: ./.github/workflows/verify.yml\n', '    uses: ./.github/workflows/verify.yml\n    secrets: inherit\n', /verify is given a secret/],
  ['release.yml', '    uses: ./.github/workflows/verify.yml\n', '    uses: somebody/else/.github/workflows/verify.yml@main\n', /is the workflow of somebody else/],
  ['release.yml', 'npm ci --ignore-scripts --no-audit --no-fund\n', 'npm ci\n', /lets packages run code beside a secret/],
  ['release.yml', '        run: node tools/release/publish.mjs "$RUNNER_TEMP/signed"\n', '        run: npm ci && node tools/release/publish.mjs "$RUNNER_TEMP/signed"\n', /publish runs npm beside a right to write/],
  ['release.yml', "        if: needs.plan.outputs.kind == 'release'\n", '        if: ${{ !cancelled() }}\n', /packs goes on after a failure/],
  ['release.yml', "\n    if: needs.plan.outputs.kind == 'release'\n", '\n    if: always()\n', /announce runs although what it needs has failed/],
  ['release.yml', '        machine: [ubuntu-24.04, ubuntu-24.04-arm]\n', '        machine: [ubuntu-24.04, my-own]\n', /runs on ubuntu-24\.04, my-own/],
  ['deploy.yml', '    environment: production\n', '', /cluster is given a secret without an environment/],
  ['deploy.yml', '    environment: production\n', "    environment: ${{ '' }}\n", /cluster is given a secret without an environment/],
  ['verify.yml', 'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0', 'actions/github-script@a0853c24544627f65ddf259abe73b1d18a591444', /github-script, which is not on the list of actions/],
  ['verify.yml', '          persist-credentials: false\n', '          persist-credentials: false\n          ref: ${{ github.head_ref }}\n', /words somebody else chose outside of env/],
  ...["github['event'].pull_request.title", 'github [ "head_ref" ]', 'toJSON(github)', 'github . head_ref', "inputs['version']"].map((words) => ['verify.yml', '          persist-credentials: false\n', `          persist-credentials: false\n          ref: \${{ ${words} }}\n`, /words somebody else chose outside of env/] as const),
  ['verify.yml', '      - run: npm ci\n', '      - run: echo\n        shell: bash -c {0}\n', /has a shell of its own/],
  ['verify.yml', '      - run: npm ci\n', '      - run: eval "$TITLE"\n', /runs text as a program/],
  ['verify.yml', '      - run: npm ci\n', '      - run: node -e "x()"\n', /runs text as a program/],
  ['verify.yml', '      - run: npm ci\n', '      - run: node -p "fetch(process.env.X)"\n', /runs text as a program/],
  ['verify.yml', '      - run: npm ci\n', '      - run: docker run alpine:latest\n', /not named by its digest: docker run/],
  ['verify.yml', '      - run: npm ci\n', '      - run: sudo apt-get -y install jq\n', /installs what no list of ours names/],
  ['verify.yml', '      - run: npm ci\n', '      - run: npm x --yes somebody\n', /installs what no list of ours names/],
  ['verify.yml', '      - run: npm ci\n', '      - run: gh release download v1 && ./tool\n', /installs what no list of ours names/],
  ['verify.yml', '      - run: npm ci\n', '      - run: npm test || echo failed\n', /goes on after a failure/],
];

for (const [file, from, to, says] of PLANTED) {
  test(`found in ${file}: ${to.trim().split('\n').at(-1) || `without ${from.trim()}`}`, () => {
    const text = textOf(file);
    assert.ok(text.includes(from), `${file} has not: ${from}`);
    assert.match(`${breaches(file, text.replace(from, () => to))}\n`, says);
  });
}

test('a workflow nobody listed gets no right, and one that is empty is no success', () => {
  const signing = textOf('release.yml');
  assert.match(breaches('another.yml', signing), /another\.yml\/sign may write: id-token/);
  assert.match(breaches('another.yml', signing), /another\.yml\/packs is given a secret/);
  assert.match(breaches('none.yml', 'on: push\npermissions: { contents: read }\n'), /has no job/);
});

test('the reader takes what the workflows are written in', () => {
  const read = readWorkflow('# a\non:\n  push:\n    branches: [main, "a, b"]\nenv: { A: "1", B: two }\njobs:\n  one:\n    steps:\n      - uses: a/b@c # note\n        with:\n          x: 1\n      - run: |\n          echo "# kept"\n            deeper\n\n          end\n        env:\n          Y: it\'s\n      -\n        run: >-\n          a\n          b\n    list:\n    - x\n    - true\n    empty:\n');
  assert.deepEqual(read, { on: { push: { branches: ['main', 'a, b'] } }, env: { A: '1', B: 'two' }, jobs: { one: { steps: [{ uses: 'a/b@c', with: { x: 1 } }, { run: 'echo "# kept"\n  deeper\n\nend\n', env: { Y: "it's" } }, { run: 'a b' }], list: ['x', true], empty: null } } });
});

test('what the reader does not know it refuses, so that no rule is passed over', () => {
  for (const [text, says] of [
    ['a: &x 1\n', /not taken here/], ['a: *x\n', /not taken here/], ['a: !!str 1\n', /not taken here/], ['a: 1\na: 2\n', /there twice/], ['a: { b: 1, b: 2 }\n', /there twice/],
    ['a:\n\tb: 1\n', /a tab/], ['a: 1\n---\nb: 2\n', /more than one document/], ['a:\n  - 1\n  b: 2\n', /deeper than what is before it/], ['a: [1,\n  2]\n', /goes over its line|goes on/], ['a: one\n  two\n', /goes on over its line/],
    ['a: "x\\u0041"\n', /quotes/], ['<<: { a: 1 }\n', /not a key/], ['a:\n    b: 1\n  c: 2\n', /not a key|deeper|not understood/], ['a: |2\n  x\n', /not taken here/], ['"a: b": 1\n? x\n', /not a key/],
  ] as const) assert.throws(() => readWorkflow(text), says, text);
});
