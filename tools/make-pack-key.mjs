/**
 * Makes the key a release signs its packs with. The private half goes to the output, for the secret
 * store of whoever makes releases; the public half goes into a file, which is published with the
 * release and which operators name in PACKS_TRUSTED_KEYS (decision 0099).
 * Usage: node tools/make-pack-key.mjs --public <file> [--kid <name>] > <file outside the repository>
 */
import { existsSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';

/** @param {string} message @returns {never} */
function refuse(message) {
  console.error(`make-pack-key: ${message}`);
  process.exit(1);
}

const { values } = parseArgs({ options: { public: { type: 'string' }, kid: { type: 'string' } } });
const kid = values.kid ?? `packs-${new Date().toISOString().slice(0, 10)}`;
if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) refuse('--kid takes letters, digits, dots, hyphens and underscores');
if (!values.public) refuse('--public must name the file for the public half');
if (existsSync(values.public)) refuse('the file for the public half is there already; a key is never written over another');
if (process.stdout.isTTY) refuse('this prints a private key; send it into a file or a secret store');
const algorithms = /** @type {const} */ (['ed25519', 'ml-dsa-65']);
const missing = algorithms.find((alg) => !cryptoRegistry.isAvailable(alg));
if (missing) refuse(`this runtime has no ${missing}`);
const pairs = algorithms.map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: `${kid}-${alg}` }));
writeFileSync(values.public, `${JSON.stringify({ keys: pairs.map(({ publicKey }) => cryptoRegistry.exportPublicKey(publicKey)) }, null, 2)}\n`, { flag: 'wx' });
process.stdout.write(`${JSON.stringify({ keys: pairs.map(({ privateKey }) => cryptoRegistry.exportPrivateKey(privateKey)) })}\n`);
console.error(`make-pack-key: ${pairs.map(({ publicKey }) => publicKey.kid).join(', ')}; the public half is in ${values.public}`);
