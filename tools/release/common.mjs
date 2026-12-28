/**
 * What the programs of a release share. The jobs that sign and publish run them without a package from npm:
 * nothing here may import one, nor a package of ours, which would have to be compiled first.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The registry of a job, on its own machine: gone with it. */
export const STAGE = process.env['STAGE'] ?? 'localhost:5000/release';
export const ARCHITECTURES = Object.freeze(/** @type {const} */ (['amd64', 'arm64']));
export const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const root = join(import.meta.dirname, '../..');

/** @param {string} name */
export function needed(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Runs a program and gives back what it printed, as it is. Throws with its words when it fails. @param {string} program @param {readonly string[]} args @param {{ cwd?: string, input?: string, env?: NodeJS.ProcessEnv }} [options] */
export function run(program, args, options = {}) {
  const { status, stdout, stderr, error } = spawnSync(program, [...args], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...options });
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} ${args.slice(0, 2).join(' ')} ended with ${status}: ${stderr.slice(-4000)}${stdout.slice(-2000)}`);
  return stdout;
}

/** The SHA-256 of a file, by the program of the system: only the kernel package may use Node's. @param {string} path */
export const sha256 = (path) => /^\\?([0-9a-f]{64}) /.exec(run('sha256sum', [path]))?.[1] ?? '';

/** Whether a name is of the registry that lives inside a job, which speaks without TLS. @param {string} name */
export const isLocal = (name) => /^localhost(?::\d+)?\//.test(name);

/** Hands a value to the jobs that follow. @param {string} name @param {string} value */
export function hand(name, value) {
  if (/[\r\n]/.test(value)) throw new Error(`${name} has more than one line`);
  console.log(`${name}=${value}`);
  if (process.env['GITHUB_OUTPUT']) appendFileSync(process.env['GITHUB_OUTPUT'], `${name}=${value}\n`);
}

/** Shows something on the page of the run. @param {string} text */
export function show(text) {
  console.log(text);
  if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${text}\n`);
}

/** @param {string} message @returns {never} */
export function wrong(message) {
  throw new Error(message);
}

/** An empty directory, or an error. @param {string} path */
export function fresh(path) {
  mkdirSync(path, { recursive: true });
  if (readdirSync(path).length > 0) throw new Error(`${path} is not empty`);
  return path;
}

/** Runs the program of a file when it is the one that was started. @param {ImportMeta} meta @param {() => Promise<void> | void} main */
export async function whenStarted(meta, main) {
  if (process.argv[1] !== meta.filename) return;
  try {
    await main();
  } catch (error) {
    console.error(`${(meta.filename.split(/[\\/]/).at(-1) ?? '').replace('.mjs', '')}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
