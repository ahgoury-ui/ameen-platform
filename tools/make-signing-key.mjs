/**
 * Makes and changes the keys the server signs receipts and checkpoints with: the value SIGNING_KEY_REF
 * leads to. It holds private keys. Send it straight into a secret store or a file only the server can
 * read, never into a terminal that is recorded or into the repository. See docs/guides/signing.md.
 * Usage: node tools/make-signing-key.mjs [--kid <name>] > <file only the server can read>
 *   --after <file>     the present value: prints it with a new key in front, which begins to sign at --from
 *   --from <time>      with --after: when the new key begins, such as 2027-01-05T00:00:00Z. Default: in one hour.
 *                      Every server must have the new value before that time.
 *   --retire <file>    the present value: prints it without the private half of the key --kid, which is
 *                      valid only up to --at (default: now) from then on
 *   --public <file>    the present value: prints the public keys with their times, for whoever checks a ledger offline
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { changeSigningKeys, makeSigningKeys, publicSigningKeys, retireSigningKey } from '@ameen/server';

/** @param {string} message @returns {never} */
function stop(message) {
  console.error(`make-signing-key: ${message}`);
  process.exit(1);
}

/** @param {string | undefined} text @param {number} otherwise */
function timeOf(text, otherwise) {
  if (text === undefined) return otherwise;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(text) || Number.isNaN(Date.parse(text))) stop('a time is written in UTC, such as 2027-01-05T00:00:00Z');
  return Date.parse(text);
}

const { values } = parseArgs({ options: { kid: { type: 'string' }, after: { type: 'string' }, from: { type: 'string' }, retire: { type: 'string' }, at: { type: 'string' }, public: { type: 'string' } } });
if ([values.after, values.retire, values.public].filter((one) => one !== undefined).length > 1) stop('one of --after, --retire and --public at a time');
const now = Date.now();
const kid = values.kid ?? `ledger-${new Date(now).toISOString().slice(0, 10)}`;
if (!/^[A-Za-z0-9._-]{1,64}$/.test(kid)) stop('--kid takes letters, digits, dots, hyphens and underscores');

/** @type {unknown} */
let out;
let said = '';
try {
  if (values.public !== undefined) {
    out = publicSigningKeys(readFileSync(values.public, 'utf8'));
  } else if (values.retire !== undefined) {
    if (values.kid === undefined) stop('--retire needs --kid, the key that is taken out');
    const at = timeOf(values.at, now);
    out = retireSigningKey(readFileSync(values.retire, 'utf8'), kid, at);
    said = `${kid} is valid up to ${new Date(at).toISOString()} and can no longer sign`;
  } else if (values.after !== undefined) {
    const from = timeOf(values.from, now + 3_600_000);
    out = changeSigningKeys(readFileSync(values.after, 'utf8'), { kid, from, now });
    said = `${kid} begins to sign at ${new Date(from).toISOString()}; every server must have this value before then`;
  } else {
    const keys = makeSigningKeys(kid);
    out = keys.map((key) => cryptoRegistry.exportPrivateKey(key));
    said = keys.map(({ kid: name, alg }) => `${name} (${alg})`).join(', ');
  }
} catch (error) {
  stop(error instanceof Error ? error.message : String(error));
}
// The public keys may be shown. Everything else holds private keys.
if (values.public === undefined && process.stdout.isTTY) stop('this prints a private key; send it into a file or a secret store instead');
process.stdout.write(`${JSON.stringify(out)}\n`);
if (said) console.error(`make-signing-key: ${said}`);
