/**
 * Examines a hosted model with the sets of the packs, the paraphrases and the attacks, through the
 * ordinary model gateway. It costs money, so it is no part of verify and of no pipeline: it prints
 * what a run is expected to cost, and starts only with --yes. See docs/guides/model-gateway.md.
 * Ends with 0 only for a model that passed everything (or after an estimate), 1 for one that failed
 * or a mistake, and 2 for a sample or a run that is not complete.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { PlatformError } from '@ameen/kernel';
import { estimate, plan, sampleOf } from './lib/real-cases.mjs';
import { createMeter } from './lib/real-meter.mjs';
import { openBook, shortOf, spentIn } from './lib/real-money.mjs';
import { USAGE, cleaner, readKey, readOptions } from './lib/real-options.mjs';
import { REPORT_FORMAT, compare, levelOf, linesOf, reportOf } from './lib/real-report.mjs';
import { examine } from './lib/real-run.mjs';
import { repositoryPacks } from './lib/packs-of.mjs';

const FIRST_PAUSE_MS = 2000;
/** @type {(text: string) => string} */
let clean = (text) => text;
const say = (/** @type {string} */ text) => console.log(clean(text));

/** @param {string} path @returns {import('./lib/real-report.mjs').Report} */
function readReport(path) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  if (report?.format !== REPORT_FORMAT) throw new Error(`${path} is not a report of this command`);
  return report;
}

/** @typedef {Extract<ReturnType<typeof readOptions>, { does: 'run' }>} RunOptions */

/** @param {RunOptions} options @param {import('./lib/real-cases.mjs').Estimate} found @param {number} cases @param {boolean} sampled */
function tellEstimate({ route, provider, price, limits, spent, yes, proposes }, found, cases, sampled) {
  const before = spentIn(spent);
  const left = limits.cost > before ? limits.cost - before : 0n;
  say(`${route.id}: model ${route.model} at ${provider.endpoint}, ${price.input} and ${price.output} USD per million tokens in and out`);
  say(`${levelOf(proposes)}.`);
  say(`Estimate for ${cases} cases${sampled ? ' (a sample)' : ''}: ${found.calls} calls, about ${found.input} tokens in and ${found.output} out, ${shortOf(found.cost)}; at the very most ${shortOf(found.most)} for so many calls.`);
  say('It was counted with an offline stand-in. A real model can make some more calls or fewer, and one that thinks before it answers writes more.');
  say(`Limits: ${shortOf(limits.cost)} for all runs together, of which ${shortOf(before)} is spent; ${limits.calls} calls; ${limits.ms / 60_000} minutes.`);
  if (found.cost > left || found.calls > limits.calls) say('This is more than the limits leave: the run would end early, with a report that is partial.');
  if (!yes) say('Nothing was sent. Add --yes to start.');
}

/** @param {RunOptions} options */
async function run(options) {
  const all = plan(await repositoryPacks());
  let found = await estimate(all, options.price, options.proposes);
  const units = options.sample === undefined ? all : sampleOf(all, options.sample, found.asked);
  if (options.sample !== undefined) found = await estimate(units, options.price, options.proposes);
  tellEstimate(options, found, units.reduce((sum, { cases }) => sum + cases.length, 0), options.sample !== undefined);
  if (!options.yes) return 0;
  const key = readKey(options.key, process.env);
  clean = cleaner(key);
  const at = new Date().toISOString();
  const name = `${at.replace(/[:.]/g, '-')}-${options.route.id}`;
  mkdirSync(options.out, { recursive: true });
  const book = openBook(options.spent, name);
  try {
    return await measure(options, units, { key, book, at, path: join(options.out, `${name}.json`) });
  } finally {
    book.close();
  }
}

/** @param {RunOptions} options @param {readonly import('./lib/real-cases.mjs').Unit[]} units @param {{ readonly key: ReturnType<typeof readKey>, readonly book: import('./lib/real-money.mjs').Book, readonly at: string, readonly path: string }} run */
async function measure({ config, route, provider, price, limits, atOnce, sample, proposes }, units, { key, book, at, path }) {
  const began = performance.now();
  const meter = createMeter({ price, limits, book, fetcher: fetch });
  const model = { route: route.id, model: route.model, provider: route.provider, endpoint: provider.endpoint, price, features: route.features };
  const report = (/** @type {readonly import('./lib/real-run.mjs').UnitResult[]} */ results, /** @type {boolean} */ over) => reportOf(results, { at, seconds: Math.round((performance.now() - began) / 1000), model, spentInAll: book.spent, stopped: meter.stopped, sample, over, proposes });
  const write = (/** @type {import('./lib/real-report.mjs').Report} */ made) => writeFileSync(path, clean(`${JSON.stringify(made, null, 2)}\n`));
  process.once('SIGINT', () => meter.stop('by hand'));
  let done = 0;
  const secrets = { resolve: async () => /** @type {import('@ameen/kernel').SecretValue} */ (key) };
  const results = await examine({ units, config, secrets, meter, proposes, pace: { atOnce, pauseMs: FIRST_PAUSE_MS }, onUnit: (soFar) => {
    write(report(soFar, false));
    say(`  ${(done += 1)} of ${units.length} sets, ${meter.calls} calls, ${shortOf(book.spent - book.before)}`);
  } });
  const made = report(results, true);
  write(made);
  say(`\n${linesOf(made).join('\n')}\nReport: ${path}`);
  return made.verdict === 'passed' ? 0 : made.verdict === 'failed' ? 1 : 2;
}

try {
  const options = readOptions(process.argv.slice(2));
  if (options.does === 'help') say(USAGE);
  else if (options.does === 'compare') say(compare(readReport(options.files[0] ?? ''), readReport(options.files[1] ?? '')).join('\n'));
  else process.exitCode = await run(options);
} catch (error) {
  const issues = error instanceof PlatformError ? error.details?.['issues'] : undefined;
  const more = Array.isArray(issues) ? issues.map((issue) => `\n  ${issue.path}: ${issue.message}`).join('') : '';
  console.error(clean(`evals:real: ${error instanceof Error ? error.message : 'failed'}${more}`));
  process.exitCode = 1;
}
