/**
 * Holds the threat model (security/threat-model.json) against the tests that ran: every control names
 * tests, and each of them must be among the results of the test stage and have passed. The tests are
 * not run again: the file the test stage wrote is read (tools/lib/test-results.mjs), so `npm test`, or
 * the test stage of verify, comes first. A test that was renamed, removed, skipped or that failed is a
 * failure, and so is a run that ended with a failure, whatever failed in it. A test the model allows to
 * be skipped on some systems is shown as SKIP with the reason, and never as passed; where no test of a
 * control passed, the stage says SKIP. Under REQUIRE_CONTROLS=1 no named test may be skipped at all.
 * Usage: node tools/check-threat-model.mjs [--root <dir>]
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { rootFromArgs } from './lib/files.mjs';
import { SKIPPED } from './lib/find-browser.mjs';
import { RESULTS_FILE } from './lib/test-results.mjs';
import { judgeModel, modelProblems, readResults } from './lib/threat-model.mjs';

const MODEL = 'security/threat-model.json';
const root = rootFromArgs();

/**
 * @param {readonly string[]} lines
 * @returns {never}
 */
function fail(lines) {
  for (const line of lines) console.error(`threat model: ${line}`);
  console.error(`threat model: ${lines.length} ${lines.length === 1 ? 'fault' : 'faults'}`);
  process.exit(1);
}

/** @returns {import('./lib/threat-model.mjs').ThreatModel} */
function readModel() {
  if (!existsSync(join(root, MODEL))) fail([`${MODEL} is missing`]);
  try {
    return JSON.parse(readFileSync(join(root, MODEL), 'utf8'));
  } catch (error) {
    return fail([`${MODEL} cannot be read: ${error instanceof Error ? error.message : String(error)}`]);
  }
}

const model = readModel();
const wrong = modelProblems(model, (path) => !path.includes('..') && existsSync(join(root, path)));
if (wrong.length > 0) fail(wrong);

const resultsPath = join(root, RESULTS_FILE);
if (!existsSync(resultsPath)) fail([`no results of a test run (${RESULTS_FILE}): run "npm test" first, or the whole of "npm run verify"`]);
const run = readResults(readFileSync(resultsPath, 'utf8'));
if (!run) fail([`${RESULTS_FILE} is of a test run that did not end: run the tests again`]);
const { results, started, status } = /** @type {NonNullable<typeof run>} */ (run);

// A test that was changed after the run began is not the test whose result is read.
const changed = [...new Set(model.controls.flatMap(({ tests }) => tests.map(({ file }) => file)))].filter((file) => statSync(join(root, file)).mtimeMs > Date.parse(started) + 1000);
if (changed.length > 0) fail(changed.map((file) => `${file} was changed after the tests ran (${started}): run the tests again`));

const required = process.env['REQUIRE_CONTROLS'] === '1';
const { faults, skipped, notShown, passed } = judgeModel(model, results);
for (const line of skipped) console.log(`SKIP  ${line}`);
const counted = `${model.controls.length} controls name ${model.controls.reduce((count, { tests }) => count + tests.length, 0)} tests; ${passed} passed in the run of ${started}, ${skipped.length} were skipped where the model says they may be`;
if (required && notShown.length > 0) console.error(`FAIL  threat model: ${counted}. No test passed here for: ${notShown.join(', ')}`);
// A run in which anything failed is no ground to stand on, whichever test it was. It is said where no named test is at fault already.
const failedRun = status === 0 || faults.length > 0 ? [] : [`the test run of ${started} ended with a failure: run the tests again, and see them pass`];
const demanded = required ? skipped.map((line) => `${line}: skipped, and REQUIRE_CONTROLS=1 lets no named test be skipped`) : [];
if (faults.length + failedRun.length + demanded.length > 0) fail([...faults, ...failedRun, ...demanded]);
if (notShown.length > 0) {
  console.error(`SKIP  threat model: ${counted}. No test passed here for: ${notShown.join(', ')}`);
  process.exitCode = SKIPPED;
} else {
  console.log(`threat model: ${counted}. ${model.remaining.length} risks are stated as remaining, ${model.open.length} places as open`);
}
