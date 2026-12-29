/**
 * Makes a key under which the keys of the tenants are wrapped, and prints the one line that goes
 * into the secret WRAPPING_KEY_REF names. To change the key, put a new line in front of the old
 * one, separated by a comma: the first wraps, the others still open what they wrapped.
 * Whoever loses every key of that secret loses what the tenants stored. Keep a copy where the
 * backups of the database are not.
 * Usage: node tools/make-wrapping-key.mjs [--name <name>]
 */
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';

const { values: { name = `w${new Date().toISOString().slice(0, 10).replaceAll('-', '')}` } } = parseArgs({ options: { name: { type: 'string' } } });
if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) {
  console.error('make-wrapping-key: a name is 1 to 32 lowercase letters, digits and hyphens');
  process.exit(1);
}
console.log(`${name}:${Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url')}`);
