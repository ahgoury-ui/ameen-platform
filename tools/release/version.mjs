/**
 * Whether a version is published already: asked before anything is built or signed for it, and again before it is
 * given its name. A version is never changed.
 * Usage: node tools/release/version.mjs [--strict]    with IMAGE_NAME and VERSION
 */
import { spawnSync } from 'node:child_process';
import { isLocal, needed, whenStarted, wrong } from './common.mjs';

/** What a registry says of a name: its digest, that there is none, or why it does not say. `denied`: that is what ghcr.io says of a package that does not exist, and of one that is somebody else's. @param {string} name @returns {{ digest?: string, unknown?: string, denied?: boolean }} */
export function ask(name) {
  const { status, stdout, stderr, error } = spawnSync('oras', ['resolve', ...(isLocal(name) ? ['--plain-http'] : []), name], { encoding: 'utf8' });
  if (error) throw error;
  if (status === 0) return { digest: stdout.trim() };
  return /not found/i.test(stderr) ? {} : { unknown: stderr.trim(), denied: /\bdenied\b/i.test(stderr) };
}

/** The digest a name has, or nothing where there is none. Any other answer is an error. @param {string} name */
export function digestOf(name) {
  const { digest, unknown } = ask(name);
  return unknown === undefined ? digest : wrong(`the registry does not say what ${name} is: ${unknown}`);
}

/**
 * Refuses a version that is there and is another. @param {readonly (readonly [name: string, own?: string])[]} names with the digest that may be there @param {string} version
 * @param {{ strict?: boolean }} [options] `strict`: whoever is signed in goes on with a clear answer, or with "denied", which cannot be told from a first release: then nothing is copied without the right to, and the name is given only after `digestOf` has said that it is free
 */
export function refuseTaken(names, version, { strict = false } = {}) {
  for (const [name, own] of names) {
    const { digest, unknown, denied } = ask(`${name}:${version}`);
    if (digest !== undefined && digest !== own) wrong(`${name}:${version} is there already, and is ${digest}. A version is never changed: make a new one`);
    if (unknown !== undefined && strict && !denied) wrong(`the registry does not say whether ${name}:${version} is there: ${unknown}`);
    // Before the first release there is no such package, which some registries do not say to a stranger. It is asked again at the end.
    if (unknown !== undefined) console.log(`${name}:${version}: the registry does not say yet whether it is there (${unknown})`);
  }
}

await whenStarted(import.meta, () => {
  const [image, version, strict] = [needed('IMAGE_NAME'), needed('VERSION'), process.argv.includes('--strict')];
  // A rehearsal shows with it what the registry of a release answers to whoever is signed in, and what follows. It only reads.
  if (strict) for (const name of [image, `${image}/ameen`]) console.log(`${name}:${version}: ${JSON.stringify(ask(`${name}:${version}`))}`);
  refuseTaken([[image], [`${image}/ameen`]], version, { strict });
  console.log(`${version} is not published yet, as far as the registry says: a release goes on`);
});
