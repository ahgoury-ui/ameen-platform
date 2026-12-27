/**
 * Makes the key a release signs its packs with, and prints nothing of it. The private half is for the
 * secret store of whoever makes releases; the public half is published with the release, and operators
 * name it in PACKS_TRUSTED_KEYS (decision 0099).
 * Usage: node tools/make-pack-key.mjs --private <file outside the repository> --public <file> [--kid <name>]
 * Exit code: 0 both files are there, 1 neither was made.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { PACK_ALGORITHMS, packKeyId } from './lib/pack-key.mjs';

/** @param {string} message @returns {never} */
function refuse(message) {
  console.error(`make-pack-key: ${message}`);
  process.exit(1);
}

/** Both files or none. One that was there before is neither written nor removed. @param {readonly (readonly [path: string, value: unknown, mode: number])[]} files */
function writeAll(files) {
  /** @type {string[]} */
  const made = [];
  try {
    for (const [path, value, mode] of files) {
      writeFileSync(path, '', { flag: 'wx', mode });
      made.push(path);
      writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
    }
  } catch (error) {
    for (const path of made) rmSync(path, { force: true });
    refuse(`no key was made: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const { values } = parseArgs({ options: { private: { type: 'string' }, public: { type: 'string' }, kid: { type: 'string' } } });
const kid = values.kid ?? `packs-${new Date().toISOString().slice(0, 10)}`;
if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) refuse('--kid takes letters, digits, dots, hyphens and underscores');
if (!values.private || !values.public) refuse('--private and --public must name the files for the two halves');
const [own, open] = [resolve(values.private), resolve(values.public)];
if (own === open) refuse('the two halves need a file each');
const there = [own, open].filter((path) => existsSync(path));
if (there.length === 2) refuse('both files are there already; a key is never written over another');
if (there.length === 1) refuse(`${there[0]} is there already, without the other half. If a run was cut off and nobody uses that file yet, delete it and run this again`);
const missing = PACK_ALGORITHMS.find((alg) => !cryptoRegistry.isAvailable(alg));
if (missing) refuse(`this runtime has no ${missing}`);
const pairs = PACK_ALGORITHMS.map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: `${kid}-${alg}` }));
const keys = pairs.map(({ publicKey }) => cryptoRegistry.exportPublicKey(publicKey));
const id = packKeyId(keys);
writeAll([[own, { keys: pairs.map(({ privateKey }) => cryptoRegistry.exportPrivateKey(privateKey)) }, 0o600], [open, { id, keys }, 0o644]]);
console.log(`make-pack-key: made ${keys.map((key) => key.kid).join(' and ')}, id ${id}. The private half is in ${own}, the public half in ${open}`);
