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
 *   --key-id <id>           with --release: the id of that key, as in the file of its public half
 *   --check                 signs nothing: --key names the public halves of a release, and each pack must be
 *                           signed with every one of them. For a build that is given signed packs
 *   --new-development-key   makes another development key and writes both halves of it
 * Exit code: 0 signed, 1 not signed.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, SIGNATURE_FILE, checkSignature, readPackFiles, signPack } from '@ameen/packs';
import { repoRoot } from './lib/files.mjs';
import { PACK_ALGORITHMS, packKeyId, publicHalves, readPackKeys, readPublicKeys } from './lib/pack-key.mjs';

const DEVELOPMENT_KEY = 'tools/pack-development-key.json';
const PUBLIC_HALF = 'packages/packs/src/development-key.ts';
const WARNING = 'DEVELOPMENT ONLY. This private key is public: anyone can sign with it. No deployment may trust it.';

/** @param {string} root */
function newDevelopmentKey(root) {
  const pairs = PACK_ALGORITHMS.map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: `pack-development-${alg}` }));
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

/** @param {string} path */
function readKeys(path) {
  const { keys, missing } = readPackKeys(path);
  for (const alg of missing) console.warn(`this runtime has no ${alg}: the packs are signed without it`);
  if (keys.length === 0) throw new Error(`${path} holds no key that this runtime can use`);
  return keys;
}

/** The key of a release, or why it is none. @param {string | undefined} path @param {string | undefined} id */
function releaseKeys(path, id) {
  if (path === undefined) throw new Error('a release is signed with a key of its own: name it with --key');
  const { keys, missing } = readPackKeys(resolve(path));
  if (missing.length > 0 || PACK_ALGORITHMS.some((alg) => !keys.some((key) => key.alg === alg))) throw new Error('a release is signed with ed25519 and ml-dsa-65, and one of them is missing here');
  const open = publicHalves(keys);
  const known = new Set(DEVELOPMENT_KEYS.map(({ spki }) => spki));
  if (open.some(({ spki }) => known.has(spki))) throw new Error('the development key is public: a release is not signed with it');
  // The id tells a build that another key is meant, and here that it is the one that is meant.
  const own = packKeyId(open);
  if (id !== own) throw new Error(`${id ? `the key is not ${id}` : 'say with --key-id which key is meant'}: its id is ${own}, as in the file of its public half`);
  return keys;
}

/**
 * @param {string} directory
 * @param {import('@ameen/kernel').SigningKey[]} keys
 */
async function sign(directory, keys) {
  const files = await readPackFiles(directory);
  const { id, version } = JSON.parse(files.get('pack.json') ?? '{}');
  if (typeof id !== 'string' || typeof version !== 'string') throw new Error(`${directory}/pack.json does not say its id and version`);
  const trusted = publicHalves(keys);
  const algorithms = keys.map(({ alg }) => alg);
  try {
    checkSignature(cryptoRegistry, { keys: trusted, require: algorithms, allow: algorithms, developmentKeys: 'accept' }, files);
    return `${id} ${version}: its signature holds`;
  } catch {
    writeFileSync(join(directory, SIGNATURE_FILE), `${JSON.stringify(signPack(cryptoRegistry, { id, version }, files, keys), null, 2)}\n`);
    return `${id} ${version}: signed with ${keys.map(({ kid }) => kid).join(' and ')}`;
  }
}

/** Whether every pack is signed with the key of a release. @param {string} packs @param {readonly string[]} all @param {string | undefined} path @param {string | undefined} id */
async function check(packs, all, path, id) {
  if (path === undefined) throw new Error('--check needs --key with the public halves');
  const keys = readPublicKeys(resolve(path));
  if (packKeyId(keys) !== id) throw new Error(`the key is not ${id ?? 'named with --key-id'}: its id is ${packKeyId(keys)}`);
  if (all.length === 0) throw new Error('there is no pack');
  const algorithms = [...PACK_ALGORITHMS];
  for (const name of all) {
    checkSignature(cryptoRegistry, { keys, require: algorithms, allow: algorithms, developmentKeys: 'refuse' }, await readPackFiles(join(packs, name)));
    console.log(`${name}: signed with ${id}`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: 'string' }, key: { type: 'string' }, 'new-development-key': { type: 'boolean' }, release: { type: 'boolean' }, check: { type: 'boolean' }, 'key-id': { type: 'string' } } });
  const root = resolve(values.root ?? repoRoot);
  if (values['new-development-key']) return newDevelopmentKey(root);
  const packs = join(root, 'packs');
  const all = readdirSync(packs, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(packs, entry.name, 'pack.json'))).map(({ name }) => name);
  if (values.check) return check(packs, all, values.key, values['key-id']);
  const keys = values.release ? releaseKeys(values.key, values['key-id']) : readKeys(values.key === undefined ? join(repoRoot, DEVELOPMENT_KEY) : resolve(values.key));
  for (const id of positionals) if (!all.includes(id)) throw new Error(`there is no pack ${id}`);
  for (const id of positionals.length > 0 ? positionals : all) console.log(await sign(join(packs, id), keys));
}

try {
  await main();
} catch (error) {
  console.error(`sign-packs: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
