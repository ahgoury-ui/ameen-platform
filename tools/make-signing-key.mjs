/**
 * Makes the key the server signs receipts and checkpoints with, and prints the value TRUST_SIGNING_KEY_REF
 * leads to: a JSON list, newest key first. It holds private keys. Send it straight into a secret store or a
 * file only the server can read, never into a terminal that is recorded or into the repository.
 * Usage: node tools/make-signing-key.mjs [--kid <name>] > <file only the server can read>
 */
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { makeSigningKeys } from '@ameen/server';

const { values } = parseArgs({ options: { kid: { type: 'string' } } });
const kid = values.kid ?? `ledger-${new Date().toISOString().slice(0, 10)}`;
if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) {
  console.error('make-signing-key: --kid takes letters, digits, dots, hyphens and underscores');
  process.exit(1);
}
const keys = makeSigningKeys(kid);
if (process.stdout.isTTY) console.error('make-signing-key: this prints a private key; send it into a file or a secret store instead');
else process.stdout.write(`${JSON.stringify(keys.map((key) => cryptoRegistry.exportPrivateKey(key)))}\n`);
console.error(`make-signing-key: ${keys.map(({ kid: name, alg }) => `${name} (${alg})`).join(', ')}`);
