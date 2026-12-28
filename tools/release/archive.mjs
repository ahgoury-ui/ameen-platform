/**
 * Hands files from one job to the next. They travel as an artifact, which any job of a run could write over;
 * their SHA-256 travels as an output of the job, which none can. The next job compares the two.
 * Usage: node tools/release/archive.mjs pack <directory> <archive> [<name of the output>]
 *        node tools/release/archive.mjs take <archive> <sha256> <empty directory>
 */
import { fresh, hand, run, sha256, whenStarted, wrong } from './common.mjs';

/** @param {string} directory @param {string} archive @param {string} name */
export function pack(directory, archive, name) {
  run('tar', ['--create', '--file', archive, '--directory', directory, '.']);
  hand(name, sha256(archive));
}

/** @param {string} archive @param {string} expected @param {string} directory */
export function take(archive, expected, directory) {
  if (!/^[0-9a-f]{64}$/.test(expected)) wrong('the job before said no SHA-256');
  const found = sha256(archive);
  if (found !== expected) wrong(`${archive} is not what the job before handed on: ${found}, and not ${expected}`);
  run('tar', ['--extract', '--file', archive, '--directory', fresh(directory), '--no-same-owner']);
  console.log(`${archive}: ${found}, as the job before said`);
}

await whenStarted(import.meta, () => {
  const [verb, one = '', two = '', three = ''] = process.argv.slice(2);
  if (verb === 'pack' && two !== '') return pack(one, two, three || 'sha256');
  if (verb === 'take' && three !== '') return take(one, two, three);
  wrong('pack <directory> <archive> [<output>], or take <archive> <sha256> <empty directory>');
});
