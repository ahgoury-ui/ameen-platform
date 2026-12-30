/**
 * The check of the threat model reads what the test stage wrote and runs no test itself: a test a
 * control names must be there and have passed. Each case here removes one thing and sees the check fail.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { STRIDE, modelProblems } from '../lib/threat-model.mjs';
import { makeTree, manifest, runTool, type Tree } from './helpers.js';

const TESTS = 'packages/kernel/tests/a.test.mjs';
const SUITE = `import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
test('the door is locked', () => {});
describe('group', () => { test('inner', () => {}); });
test('needs a database', { skip: 'no database here' }, () => {});
test('written later', { todo: true }, () => {});
if (process.env.BREAK === '1') test('the window is shut', () => assert.fail('open'));
else test('the window is shut', () => {});
`;
const OWASP = Array.from({ length: 10 }, (_, n) => ({ id: `LLM${String(n + 1).padStart(2, '0')}:2026`, title: `entry ${n + 1}` }));

interface Link { file: string; name: string; skippedWhere?: string; standIn?: { file: string; name: string } }
const link = (name: string, more: Partial<Link> = {}): Link => ({ file: TESTS, name, ...more });

/** A model with one layer, in which the controls given hold every kind of threat and every entry between them. */
function model(tests: readonly Link[][], change: (model: Record<string, unknown[]>) => void = () => {}): string {
  const whole: Record<string, unknown[]> = {
    sources: [{ name: 'a list', edition: '2026', url: 'https://lists.example/2026', opened: '2026-12-30' }],
    layers: [{ id: 'L1', name: 'kernel' }],
    owasp: OWASP,
    controls: tests.map((links, n) => ({ id: `C${n + 1}`, title: `control ${n + 1}`, layer: 'L1', stride: STRIDE, owasp: OWASP.map(({ id }) => id), tests: links })),
    open: [],
    remaining: [{ id: 'R1', title: 'what is left' }],
  };
  change(whole);
  return JSON.stringify(whole);
}

const tree = (text: string): Tree => ({
  'package.json': JSON.stringify({ name: 'x', version: '1.0.0', type: 'module' }),
  'packages/kernel/package.json': manifest('kernel', { type: 'module' }),
  [TESTS]: SUITE,
  'security/threat-model.json': text,
});

/** Runs the tests of the tree as the test stage does, and then the check. */
async function checked(t: TestContext, text: string, env: NodeJS.ProcessEnv = {}, between: (root: string) => void = () => {}): Promise<{ code: number | null; output: string; tests: number | null }> {
  const root = makeTree(t, tree(text));
  const ran = await runTool('run-tests.mjs', root, env);
  between(root);
  return { ...(await runTool('check-threat-model.mjs', root, env)), tests: ran.code };
}

test('every named test that passed in the run is counted, a test inside a suite by its whole name', async (t) => {
  const { code, output, tests } = await checked(t, model([[link('the door is locked'), link('group > inner')], [link('the window is shut')]]));
  assert.deepEqual([tests, code], [0, 0], output);
  assert.match(output, /threat model: 2 controls name 3 tests; 3 passed in the run of 2\d{3}-.*, 0 were skipped where the model says they may be\. 1 risks are stated as remaining, 0 places as open/);
});

test('a test that was renamed or removed, one that failed, one that was skipped and one that is only marked as to do each fail the check', async (t) => {
  const cases: readonly (readonly [Link, RegExp, NodeJS.ProcessEnv?])[] = [
    [link('the door is closed'), /C1: packages\/kernel\/tests\/a\.test\.mjs: "the door is closed" is not among the tests that ran: it was renamed or removed, or its file did not run/],
    [link('inner'), /"inner" is not among the tests that ran/],
    [{ file: 'packages/kernel/package.json', name: 'the door is locked' }, /"the door is locked" is not among the tests that ran/],
    [link('the window is shut'), /"the window is shut" failed/, { BREAK: '1' }],
    [link('needs a database'), /"needs a database" was skipped, and the model does not say that it may be \(no database here\)/],
    [link('written later'), /"written later" was only marked as to do/],
  ];
  for (const [named, said, env] of cases) {
    const { code, output } = await checked(t, model([[link('the door is locked'), named]]), env);
    assert.equal(code, 1, output);
    assert.match(output, said);
    assert.match(output, /threat model: 1 fault\n/);
  }
});

test('a test that may be skipped on some systems is shown as skipped with both reasons and is never counted as passed', async (t) => {
  const may = link('needs a database', { skippedWhere: 'where no database is given' });
  const beside = await checked(t, model([[link('the door is locked'), may]]));
  assert.equal(beside.code, 0, beside.output);
  assert.match(beside.output, /^SKIP {2}C1: packages\/kernel\/tests\/a\.test\.mjs: "needs a database": where no database is given; the test says: no database here$/m);
  assert.match(beside.output, /1 controls name 2 tests; 1 passed .*, 1 were skipped where the model says they may be/);

  // A control of which nothing but that test is named was not shown here: the stage says so, and fails where everything is required.
  const alone = model([[link('the door is locked')], [may]]);
  const skipped = await checked(t, alone);
  assert.equal(skipped.code, 3, skipped.output);
  assert.match(skipped.output, /^SKIP {2}threat model: .*No test passed here for: C2$/m);
  const required = await checked(t, alone, { REQUIRE_CONTROLS: '1' });
  assert.equal(required.code, 1, required.output);
  assert.match(required.output, /^FAIL {2}threat model: .*No test passed here for: C2$/m);
});

test('where everything is required, a named test that was skipped fails the check even beside one that passed, and a stand-in too', async (t) => {
  const may = link('needs a database', { skippedWhere: 'where no database is given' });
  const absent = link('rows of another tenant are not returned', { standIn: { file: TESTS, name: 'needs a database' }, skippedWhere: 'where no database is given' });
  for (const skippedLink of [may, absent]) {
    const text = model([[link('the door is locked'), skippedLink]]);
    assert.equal((await checked(t, text)).code, 0, 'without the demand it is shown as skipped');
    const { code, output } = await checked(t, text, { REQUIRE_CONTROLS: '1' });
    assert.equal(code, 1, output);
    assert.ok(output.split('\n').some((line) => line.startsWith('threat model: C1: ') && line.endsWith(`"${skippedLink.name}": where no database is given; the test says: no database here: skipped, and REQUIRE_CONTROLS=1 lets no named test be skipped`)), output);
    assert.doesNotMatch(output, /risks are stated as remaining/);
  }
});

test('the results of a run that ended with a failure show nothing, even where every named test passed', async (t) => {
  const { code, output, tests } = await checked(t, model([[link('the door is locked')]]), { BREAK: '1' });
  assert.deepEqual([tests, code], [1, 1], output);
  assert.match(output, /^threat model: the test run of 2\d{3}-\S+ ended with a failure: run the tests again/m);
  assert.doesNotMatch(output, /risks are stated as remaining/);
});

test('a test that is not told of where it cannot run is known by its stand-in, and only while that is skipped', async (t) => {
  const standIn = { file: TESTS, name: 'needs a database' };
  const absent = link('rows of another tenant are not returned', { standIn, skippedWhere: 'where no database is given' });
  const { code, output } = await checked(t, model([[link('the door is locked'), absent]]));
  assert.equal(code, 0, output);
  assert.match(output, /^SKIP {2}C1: .*"rows of another tenant are not returned": where no database is given; the test says: no database here$/m);
  // A stand-in that ran says nothing of the test it stands for.
  const ran = await checked(t, model([[link('the door is locked'), { ...absent, standIn: { file: TESTS, name: 'the door is locked' } }]]));
  assert.equal(ran.code, 1, ran.output);
  assert.match(ran.output, /"rows of another tenant are not returned" is not among the tests that ran/);
});

test('without the results of a test run, with those of a run that did not end, or with a test changed since, nothing is taken as passed', async (t) => {
  const text = model([[link('the door is locked')]]);
  const none = await runTool('check-threat-model.mjs', makeTree(t, tree(text)));
  assert.equal(none.code, 1);
  assert.match(none.output, /no results of a test run \(dist\/test-results\.jsonl\): run "npm test" first/);

  const cut = await checked(t, text, {}, (root) => {
    const file = join(root, 'dist/test-results.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n'));
  });
  assert.equal(cut.code, 1);
  assert.match(cut.output, /is of a test run that did not end/);

  const later = new Date(Date.now() + 60_000);
  const changed = await checked(t, text, {}, (root) => utimesSync(join(root, TESTS), later, later));
  assert.equal(changed.code, 1);
  assert.match(changed.output, /packages\/kernel\/tests\/a\.test\.mjs was changed after the tests ran/);
});

test('a run of the tests begins the results anew: a test that no longer runs is not found in what an earlier run left', async (t) => {
  const root = makeTree(t, tree(model([[link('the door is locked')]])));
  assert.equal((await runTool('run-tests.mjs', root)).code, 0);
  writeFileSync(join(root, TESTS), SUITE.replace('the door is locked', 'the door is closed'));
  const past = new Date(Date.now() - 3_600_000);
  assert.equal((await runTool('run-tests.mjs', root)).code, 0);
  utimesSync(join(root, TESTS), past, past);
  const { code, output } = await runTool('check-threat-model.mjs', root);
  assert.equal(code, 1, output);
  assert.match(output, /"the door is locked" is not among the tests that ran/);
});

test('a model that leaves a place empty without saying so, or names nothing that shows a control, is refused before any result is read', async (t) => {
  const good = [[link('the door is locked')]];
  const cases: readonly (readonly [string, RegExp])[] = [
    [model(good, (m) => (m['controls'] = [{ ...(m['controls']?.[0] as object), stride: ['spoofing'] }])), /L1, tampering: no control, and nothing under "open" says why/],
    [model(good, (m) => (m['controls'] = [{ ...(m['controls']?.[0] as object), owasp: ['LLM01:2026'] }])), /LLM02:2026: no control, and nothing under "open" says why/],
    [model(good, (m) => (m['controls'] = [{ ...(m['controls']?.[0] as object), tests: [] }])), /C1: a control names at least one test/],
    [model([[{ file: 'packages/kernel/tests/gone.test.mjs', name: 'x' }]]), /C1: packages\/kernel\/tests\/gone\.test\.mjs does not exist/],
    [model([good[0] as Link[], good[0] as Link[]], (m) => (m['controls'] = (m['controls'] ?? []).map((one) => ({ ...(one as object), id: 'C1' })))), /C1: this id is used twice/],
    [model(good, (m) => (m['owasp'] = OWASP.slice(1))), /the list of OWASP has ten entries, and the model has 9/],
    [model(good, (m) => (m['sources'] = [{ name: 'a list', edition: '2026', url: 'https://lists.example', opened: 'lately' }])), /a source has a name, an edition, an address and the day it was opened/],
    [model(good, (m) => (m['open'] = [{ layer: 'L1', stride: 'tampering' }])), /open: every line names a layer and a kind of threat, or an entry of OWASP, and says why/],
    ['{"controls": []}', /the model has no list "sources"/],
    ['not json', /security\/threat-model\.json cannot be read/],
  ];
  for (const [text, said] of cases) {
    const { code, output } = await runTool('check-threat-model.mjs', makeTree(t, tree(text)));
    assert.equal(code, 1, output);
    assert.match(output, said);
  }
  // A place that is left open says so, and then the model is whole.
  const open = model(good, (m) => {
    m['controls'] = [{ ...(m['controls']?.[0] as object), stride: STRIDE.slice(1), owasp: OWASP.slice(1).map(({ id }) => id) }];
    m['open'] = [{ layer: 'L1', stride: 'spoofing', why: 'nothing here signs in' }, { owasp: 'LLM01:2026', why: 'no model is called here' }];
  });
  const { code, output } = await checked(t, open);
  assert.equal(code, 0, output);
  assert.match(output, /1 risks are stated as remaining, 2 places as open/);
});

test('the model of this repository is whole, covers every layer of the architecture, and the guide names each of its controls, open places and remaining risks', () => {
  const root = join(import.meta.dirname, '../..');
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const own = JSON.parse(read('security/threat-model.json')) as { layers: { id: string }[]; owasp: { id: string }[]; controls: { id: string; limits?: string; tests: unknown[] }[]; open: { why: string }[]; remaining: { id: string; title: string }[]; sources: { opened: string }[] };
  assert.deepEqual(modelProblems(own, (path) => existsSync(join(root, path))), []);
  assert.deepEqual(own.layers.map(({ id }) => id), ['kernel', 'state', 'gateways', 'runtime', 'edge', 'apps', 'delivery']);
  assert.deepEqual(own.owasp.map(({ id }) => id), Array.from({ length: 10 }, (_, n) => `LLM${String(n + 1).padStart(2, '0')}:2026`));
  assert.ok(own.remaining.length > 0, 'a model without a risk that remains says more than anybody knows');
  const guide = read('docs/guides/security.md');
  for (const { id } of [...own.controls, ...own.remaining]) assert.ok(guide.includes(`\`${id}\``), `the guide does not name ${id}`);
  for (const { title } of own.remaining) assert.ok(guide.includes(title), `the guide does not say: ${title}`);
  for (const { why } of own.open) assert.ok(guide.includes(why), `the guide does not say: ${why}`);
});
