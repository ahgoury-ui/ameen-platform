/**
 * Runs OpenTofu on a copy of a module of deploy/terraform, as a program that is named or as a container image.
 * The providers are stood in for, so no cloud is asked anything; to describe themselves they are fetched once,
 * by the lock file of the module.
 *   TOFU                   the program
 *   CLOUD_TOOLS=container  its image instead, with podman or docker
 *   TF_PLUGIN_CACHE_DIR    keeps the providers between runs; with the image, a volume or directory of the engine
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { findEngine, run } from './engine.mjs';
import { repoRoot } from './files.mjs';

/** The version this is tried with; tools/release/tools.sh has the same as a program, with its checksum. */
export const TOFU_IMAGE = 'ghcr.io/opentofu/opentofu:1.13.13@sha256:79514abe79c004fdc03e529f9289ae3d2eb4cb0c0f816b1768654c61f42de607';
export const CLOUDS = Object.freeze(['gcp', 'aws', 'azure']);
export const MODULES = join(repoRoot, 'deploy/terraform');

export const hasTofu = () => process.env['CLOUD_TOOLS'] === 'container' || Boolean(process.env['TOFU']);

/** @typedef {{ readonly file: string, readonly from: string, readonly to: string, readonly every?: boolean }} Change */

/** A copy of one module to work in. `close` removes it. @param {string} cloud */
export function openModule(cloud) {
  const base = mkdtempSync(join(tmpdir(), `ameen-${cloud}-`));
  const at = join(base, 'module');
  cpSync(join(MODULES, cloud), at, { recursive: true, filter: (path) => basename(path) !== '.terraform' });
  mkdirSync(join(base, 'data'));
  const cache = process.env['TF_PLUGIN_CACHE_DIR'];
  const engine = process.env['CLOUD_TOOLS'] === 'container' ? findEngine() : undefined;
  /** @param {string[]} args */
  const tofu = (...args) => {
    if (engine === undefined) return run(process.env['TOFU'] ?? 'tofu', args, /** @type {any} */ ({ cwd: at, env: { ...process.env, TF_DATA_DIR: join(base, 'data'), TF_IN_AUTOMATION: '1', TF_CLI_ARGS: '-no-color', CHECKPOINT_DISABLE: '1' } }));
    return run(engine, ['run', '--rm', '--volume', `${base}:/work`, ...(cache ? ['--volume', `${cache}:/cache`, '--env', 'TF_PLUGIN_CACHE_DIR=/cache'] : []), '--env', 'TF_DATA_DIR=/work/data', '--env', 'TF_CLI_ARGS=-no-color', '--workdir', '/work/module', TOFU_IMAGE, ...args]);
  };
  return Object.freeze({
    at,
    /** What it says, whether it worked or not. @param {string[]} args */
    tofu(...args) {
      const { status, stdout, stderr, error } = tofu(...args);
      if (error) throw error;
      return { status, said: `${stdout}${stderr}` };
    },
    /** Runs the tests of the module, or one file of them, and gives what each run found. @param {string} [file] */
    test(file) {
      const { status, stdout, stderr, error } = tofu('test', '-json', '-verbose', ...(file ? [`-filter=tests/${file}`] : []));
      if (error) throw error;
      const lines = stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
      const faults = lines.filter(({ type }) => type === 'diagnostic').map(({ diagnostic }) => `${diagnostic.summary}: ${diagnostic.detail}`);
      const unrefused = lines.filter((line) => line.diagnostic?.summary === 'Missing expected failure').map((line) => String(line['@testrun']));
      const states = lines.filter(({ type }) => type === 'test_state' || type === 'test_plan').map((line) => ({ file: String(line['@testfile']).replace('tests/', ''), run: String(line['@testrun']), found: line.test_state ?? line.test_plan }));
      return { status, faults, unrefused, states, runs: lines.filter(({ type }) => type === 'test_run').map(({ test_run: one }) => ({ run: String(one.run), status: String(one.status) })), said: `${faults.join('\n')}\n${stderr}` };
    },
    /** Gives each run of a file a file of its own, because after one that fails the rest of its file is skipped; takes the other tests away. @param {string} file */
    apart(file) {
      const tests = join(at, 'tests');
      const [stands = '', ...runs] = readFileSync(join(tests, file), 'utf8').replaceAll('\r\n', '\n').split(/^run /m);
      for (const name of readdirSync(tests).filter((one) => one.endsWith('.tftest.hcl'))) rmSync(join(tests, name));
      return runs.map((one, index) => {
        writeFileSync(join(tests, `run_${index}.tftest.hcl`), `${stands}run ${one}`);
        return /** @type {string} */ (/^"(\w+)"/.exec(one)?.[1]);
      });
    },
    /** Changes the copy. A text that is not there once is a fault of whoever asked. @param {readonly Change[]} changes */
    change(changes) {
      for (const { file, from, to, every = false } of changes) {
        const text = readFileSync(join(at, file), 'utf8').replaceAll('\r\n', '\n');
        const times = text.split(from).length - 1;
        if (times === 0 || (times > 1 && !every)) throw new Error(`${cloud}/${file} has ${times} times: ${from}`);
        writeFileSync(join(at, file), text.replaceAll(from, () => to));
      }
    },
    close: () => rmSync(base, { recursive: true, force: true, maxRetries: 5 }),
  });
}
