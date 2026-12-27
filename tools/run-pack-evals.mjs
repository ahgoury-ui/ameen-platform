/**
 * Checks every pack under packs/ (its form, its references, its signature, its evaluation sets),
 * and then runs every set against the turn engine, composed in memory with the offline model.
 * A set fails below its threshold, and below the baseline its pack records. Where rules and
 * patterns leave a request open, a keyword stub stands in for the model; the report counts those
 * cases apart, and they say nothing about a real model. The documents of a set about retrieval are
 * put into use first, so that all other sets run beside them. Needs the packages built (`npm run evals` does).
 * Usage: node tools/run-pack-evals.mjs [--root <dir>] [--details]
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PlatformError, cryptoRegistry } from '@ameen/kernel';
import { CLASSIFIER_STUB_LABEL, runPack as runGate, setOutcomeOf } from '@ameen/evals';
import { DEVELOPMENT_KEYS, checkFiles, createPackLoader, readPackFiles } from '@ameen/packs';
import { packIdentity } from '@ameen/server';
import { listFiles, rootFromArgs } from './lib/files.mjs';
import { createPackEngine } from './lib/pack-engine.mjs';
import { askedOfEngine, nearestByOfflineVectors } from './lib/eval-documents.mjs';

const root = rootFromArgs([], ['details']);
const details = process.argv.includes('--details');

/** @returns {string[]} directories that hold more than a description */
function packIds() {
  if (!existsSync(join(root, 'packs'))) return [];
  const directories = readdirSync(join(root, 'packs'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  return directories.filter((id) => listFiles(root, `packs/${id}`).some((path) => path !== `packs/${id}/README.md`)).sort();
}

/** The hooks this tree was built with. Only a tool may load them by path: a deployment imports packs/hooks.ts. */
async function builtHooks() {
  const path = join(root, 'dist/packs/hooks.js');
  return existsSync(path) ? (await import(pathToFileURL(path).href)).PACK_HOOKS : {};
}

/** @param {unknown} error */
function linesOf(error) {
  if (!(error instanceof PlatformError)) return [error instanceof Error ? error.message : String(error)];
  const issues = error.details?.['issues'];
  return Array.isArray(issues) ? issues.map((issue) => `${issue.path}: ${issue.message}`) : [error.message];
}

const hooks = await builtHooks();
const ids = packIds();
let failed = 0;
let sets = 0;
let cases = 0;
/** @type {import('@ameen/packs').LoadedPack[]} */
const loaded = [];
for (const id of ids) {
  try {
    const files = await readPackFiles(join(root, 'packs', id));
    // First without the signature, so that a mistake is named and not only that something changed.
    const { evals } = checkFiles(files, hooks).content;
    // The packs of the repository are signed with its development key; a release signs them again.
    const available = DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
    loaded.push(createPackLoader({ trust: { keys: available, developmentKeys: 'accept' }, hooks }).loadFiles(files, id));
    sets += evals.length;
    cases += evals.reduce((count, set) => count + set.cases.length, 0);
  } catch (error) {
    failed += 1;
    for (const line of linesOf(error)) console.error(`packs/${id}/${line}`);
  }
}
/**
 * What a set about retrieval says beyond how many passed, with what the vectors of the offline model find alone.
 * @param {import('./lib/eval-documents.mjs').World} world
 * @param {import('@ameen/evals').EvalSet} set
 * @param {import('@ameen/evals').RetrievalResult} result
 */
async function retrievalLines(world, set, { told, near, byTag }) {
  const alone = await nearestByOfflineVectors(world, world.scope, set);
  const engine = await askedOfEngine(world, world.scope, set);
  return [
    `told right ${told.right}, told wrong ${told.wrong}, told nothing although there is an answer ${told.nothing}; the right passage among the first three for ${near.found} of ${near.total}`,
    Object.entries(byTag).map(([tag, { passed, total }]) => `${tag} ${passed} of ${total}`).join(', '),
    `the offline vectors alone put the right passage first for ${alone.right} of ${alone.total}: they are made from letters and know no meaning, so words carry this result`,
    `asked of the whole engine ${engine.right} of ${engine.total} are answered from the right document; an action of the pack is taken for ${engine.elsewhere.length}${engine.elsewhere.length > 0 ? ` (${engine.elsewhere.join(', ')})` : ''}`,
  ];
}

/**
 * How many of its sets are below what they must reach, and whether the pack as a whole passes.
 * @param {import('@ameen/packs').LoadedPack} pack
 */
async function runPack(pack) {
  const { id, content: { evals } } = pack;
  const world = await createPackEngine(pack);
  try {
    const under = { pack: packIdentity(pack), locales: pack.content.manifest.locales, sets: /** @type {import('@ameen/evals').EvalSet[]} */ (/** @type {unknown} */ (evals)) };
    const outcome = await world.as(() => runGate(world.engine, under, { onSet: async (set, result) => {
      const { shortfall } = setOutcomeOf(set, result);
      if (result.told) for (const line of await retrievalLines(world, set, /** @type {import('@ameen/evals').RetrievalResult} */ (result))) console.log(`    ${line}`);
      const baseline = set.baseline ? `, baseline ${set.baseline.passed} of ${set.baseline.total}` : ', no baseline';
      console.log(`  ${id} ${set.id}: ${result.passed} of ${result.total}${baseline}; ${result.byRules} by rules, ${result.byModel} by the stub${result.grounding ? `; answers checked against evidence: ${result.grounding.checked}, not checked: ${result.grounding.unchecked}` : ''}${shortfall ? ` -- FAILED: ${shortfall}` : ''}`);
      for (const one of result.results) if (!one.passed || details) console.log(`    ${one.passed ? 'pass' : 'FAIL'} ${one.id} (${one.decidedBy})${one.detail ? `: ${one.detail}` : ''}`);
    } }));
    // Offline nothing changes from run to run: an attack that is not met here is laid out wrongly.
    const unmet = outcome.sets.flatMap((set) => set.unmet ?? []);
    if (unmet.length > 0) console.log(`  ${id} -- FAILED: never met: ${unmet.map((one) => one.id).join(', ')}`);
    const below = outcome.sets.filter((set) => set.shortfall !== undefined || set.unmet !== undefined).length;
    if (below === 0 && !outcome.passed) console.log(`  ${id} -- FAILED: it says nothing about a model: ${outcome.problems.join('; ')}`);
    return { below, silent: below === 0 && !outcome.passed };
  } finally {
    await world.close();
  }
}

if (failed > 0) {
  console.error(`pack evaluations: ${failed} of ${ids.length} packs do not load. After a change that is meant: npm run packs:sign`);
  process.exitCode = 1;
} else if (ids.length === 0) {
  console.log('pack evaluations: no evaluation sets yet');
} else {
  console.log(`pack evaluations: ${ids.length} packs load; ${sets} evaluation sets with ${cases} cases. Offline model; where rules leave a request open: ${CLASSIFIER_STUB_LABEL}`);
  let below = 0;
  let silent = 0;
  for (const pack of loaded) {
    const found = await runPack(pack);
    below += found.below;
    if (found.silent) silent += 1;
  }
  if (silent > 0) {
    console.error(`pack evaluations: ${silent} of ${loaded.length} packs would tell nothing of a model`);
    process.exitCode = 1;
  }
  if (below > 0) {
    console.error(`pack evaluations: ${below} of ${sets} sets are below their threshold or their baseline`);
    process.exitCode = 1;
  } else console.log(`pack evaluations: ${sets} sets ran and none is below its threshold or its baseline`);
}
