/**
 * Whether a version is published already: asked before anything is built or signed for it, and again before it is
 * given its name. A version is never changed.
 * Usage: node tools/release/version.mjs    with IMAGE_NAME and VERSION
 */
import { spawnSync } from 'node:child_process';
import { isLocal, needed, whenStarted, wrong } from './common.mjs';

/** What a registry says of a name: its digest, that there is none, or why it does not say. @param {string} name @returns {{ digest?: string, unknown?: string }} */
export function ask(name) {
  const { status, stdout, stderr, error } = spawnSync('oras', ['resolve', ...(isLocal(name) ? ['--plain-http'] : []), name], { encoding: 'utf8' });
  if (error) throw error;
  if (status === 0) return { digest: stdout.trim() };
  return /not found/i.test(stderr) ? {} : { unknown: stderr.trim() };
}

/** The digest a name has, or nothing where there is none. Any other answer is an error. @param {string} name */
export function digestOf(name) {
  const { digest, unknown } = ask(name);
  return unknown === undefined ? digest : wrong(`the registry does not say what ${name} is: ${unknown}`);
}

/**
 * Refuses a version that is there and is another. @param {readonly (readonly [name: string, own?: string])[]} names with the digest that may be there @param {string} version
 * @param {{ strict?: boolean }} [options] `strict`: whoever is signed in gets a clear answer, and goes on with nothing less
 */
export function refuseTaken(names, version, { strict = false } = {}) {
  for (const [name, own] of names) {
    const { digest, unknown } = ask(`${name}:${version}`);
    if (digest !== undefined && digest !== own) wrong(`${name}:${version} is there already, and is ${digest}. A version is never changed: make a new one`);
    if (unknown !== undefined && strict) wrong(`the registry does not say whether ${name}:${version} is there: ${unknown}`);
    // Before the first release there is no such package, which some registries do not say to a stranger. It is asked again at the end.
    if (unknown !== undefined) console.log(`${name}:${version}: the registry does not say yet whether it is there (${unknown})`);
  }
}

await whenStarted(import.meta, () => {
  const [image, version] = [needed('IMAGE_NAME'), needed('VERSION')];
  refuseTaken([[image], [`${image}/ameen`]], version);
  console.log(`${version} is not published yet, as far as the registry says`);
});
