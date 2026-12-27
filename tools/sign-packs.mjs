/**
 * Signs the packs: writes packs/<id>/signature.json over every file of the pack. A pack whose
 * signature by the same keys still holds is left alone, so signing again changes nothing.
 *
 * Usage: npm run packs:sign -- [--key <file>] [--root <dir>] [<pack id>...]
 *        node tools/sign-packs.mjs ... where packages/packs is already built
 *   --key <file>            private keys: { "keys": [{ alg, kid, pkcs8 }] }. Default: the development key
 *                           of this repository, which a deployment does not trust.
 *   --release               for a release: a key of its own must be given with --key, both of its algorithms
 *                           must be there, and the development key is refused
 *   --new-development-key   makes another development key and writes both halves of it
 * Exit code: 0 signed, 1 not signed.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, SIGNATURE_FILE, checkSignature, readPackFiles, signPack } from '@ameen/packs';
import { repoRoot } from './lib/files.mjs';

const DEVELOPMENT_KEY = 'tools/pack-development-key.json';
const PUBLIC_HALF = 'packages/packs/src/development-key.ts';
const WARNING = 'DEVELOPMENT ONLY. This private key is public: anyone can sign with it. No deployment may trust it.';

/** @param {string} root */
function newDevelopmentKey(root) {
  const pairs = /** @type {const} */ (['ed25519', 'ml-dsa-65']).map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: `pack-development-${alg}` }));
  const keys = pairs.map(({ privateKey }) => cryptoRegistry.exportPrivateKey(privateKey));
  writeFileSync(join(root, DEVELOPMENT_KEY), `${JSON.stringify({ warning: WARNING, keys }, null, 2)}\n`);
  const lines = pairs.map(({ publicKey }) => {
    const { alg, kid, spki } = cryptoRegistry.exportPublicKey(publicKey);
    return `  { alg: '${alg}', kid: '${kid}', spki: '${spki}' },\n`;
  });
  const path = join(root, PUBLIC_HALF);
  const source = readFileSync(path, 'utf8');
  writeFileSync(path, source.replace(/(Object\.freeze\(\[\n)[\s\S]*?(\]\);)/, (_, start, end) => `${start}${lines.join('')}${end}`));
  console.log(`wrote ${DEVELOPMENT_KEY} and ${PUBLIC_HALF}; build again, then sign the packs`);
}

/**
 * @param {string} path
 * @returns {import('@ameen/kernel').SigningKey[]}
 */
function readKeys(path) {
  const { keys } = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(keys) || keys.length === 0) throw new Error(`${path} holds no keys`);
  const usable = keys.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
  for (const { alg } of keys) if (!cryptoRegistry.isAvailable(alg)) console.warn(`this runtime has no ${alg}: the packs are signed without it`);
  return usable.map((key) => cryptoRegistry.importPrivateKey(key));
}

/** The key of a release, or why it is none. @param {string | undefined} path */
function releaseKeys(path) {
  if (path === undefined) throw new Error('a release is signed with a key of its own: name it with --key');
  const { keys } = JSON.parse(readFileSync(resolve(path), 'utf8'));
  const read = readKeys(resolve(path));
  if (read.length !== keys.length || ['ed25519', 'ml-dsa-65'].some((alg) => !read.some((key) => key.alg === alg))) throw new Error('a release is signed with ed25519 and ml-dsa-65, and one of them is missing here');
  const known = new Set(DEVELOPMENT_KEYS.map(({ spki }) => spki));
  if (read.some((key) => known.has(cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)).spki))) throw new Error('the development key is public: a release is not signed with it');
  return read;
}

/**
 * @param {string} directory
 * @param {ReturnType<typeof readKeys>} keys
 */
async function sign(directory, keys) {
  const files = await readPackFiles(directory);
  const { id, version } = JSON.parse(files.get('pack.json') ?? '{}');
  if (typeof id !== 'string' || typeof version !== 'string') throw new Error(`${directory}/pack.json does not say its id and version`);
  const trusted = keys.map((key) => cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)));
  const algorithms = keys.map(({ alg }) => alg);
  try {
    checkSignature(cryptoRegistry, { keys: trusted, require: algorithms, allow: algorithms, developmentKeys: 'accept' }, files);
    return `${id} ${version}: its signature holds`;
  } catch {
    writeFileSync(join(directory, SIGNATURE_FILE), `${JSON.stringify(signPack(cryptoRegistry, { id, version }, files, keys), null, 2)}\n`);
    return `${id} ${version}: signed with ${keys.map(({ kid }) => kid).join(' and ')}`;
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: 'string' }, key: { type: 'string' }, 'new-development-key': { type: 'boolean' }, release: { type: 'boolean' } } });
  const root = resolve(values.root ?? repoRoot);
  if (values['new-development-key']) return newDevelopmentKey(root);
  const keys = values.release ? releaseKeys(values.key) : readKeys(values.key === undefined ? join(repoRoot, DEVELOPMENT_KEY) : resolve(values.key));
  const packs = join(root, 'packs');
  const all = readdirSync(packs, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(packs, entry.name, 'pack.json'))).map(({ name }) => name);
  for (const id of positionals) if (!all.includes(id)) throw new Error(`there is no pack ${id}`);
  for (const id of positionals.length > 0 ? positionals : all) console.log(await sign(join(packs, id), keys));
}

try {
  await main();
} catch (error) {
  console.error(`sign-packs: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
