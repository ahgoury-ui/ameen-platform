/**
 * Makes and changes the keys the server signs receipts and checkpoints with: the value SIGNING_KEY_REF
 * leads to. It holds private keys. Send it straight into a secret store or a file only the server can
 * read, never into a terminal that is recorded or into the repository. See docs/guides/signing.md.
 * Usage: node tools/make-signing-key.mjs [--kid <name>] > <file only the server can read>
 *   --after <file>     the present value: prints it with a new key in front, which begins to sign at --from
 *   --from <time>      with --after: when the new key begins, such as 2027-01-05T00:00:00Z. Default: in one hour,
 *                      or at once where no key of the value can sign any more.
 *                      Every server must have the new value before that time.
 *   --retire <file>    the present value: prints it with the key --kid valid only up to --at (default: now).
 *                      From that time on the key has no private half here. Refused while no other key could sign.
 *   --forget <file>    the present value: prints it without the earlier public key --kid, of which nothing
 *                      that is still kept was signed; for a value that has grown too long for its secret store
 *   --public <file>    the present value: prints the public keys with their times, for whoever checks a ledger offline
 *   --now <time>       the time to take for the present, in place of the clock: to try a change of keys beforehand
 * An option that means nothing in the mode it is given with is refused: --at belongs to --retire, --from to --after.
 * It says how long the value is: secret stores take values up to a length of their own (docs/guides/signing.md).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { cryptoRegistry } from '@ameen/kernel';
import { changeSigningKeys, forgetSigningKey, makeSigningKeys, publicSigningKeys, retireSigningKey } from '@ameen/server';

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

const { values } = parseArgs({ options: { kid: { type: 'string' }, after: { type: 'string' }, from: { type: 'string' }, retire: { type: 'string' }, at: { type: 'string' }, forget: { type: 'string' }, public: { type: 'string' }, now: { type: 'string' } } });
if ([values.after, values.retire, values.forget, values.public].filter((one) => one !== undefined).length > 1) stop('one of --after, --retire, --forget and --public at a time');
/** What each mode takes beside the file and --now. An option that is passed over without a word would be taken for one that was heeded. */
/** @type {Readonly<Record<'after' | 'retire' | 'forget' | 'public' | 'first', readonly string[]>>} */
const TAKES = { after: ['kid', 'from'], retire: ['kid', 'at'], forget: ['kid'], public: [], first: ['kid'] };
const mode = /** @type {keyof typeof TAKES} */ (['after', 'retire', 'forget', 'public'].find((name) => values[/** @type {'after'} */ (name)] !== undefined) ?? 'first');
for (const option of /** @type {const} */ (['kid', 'from', 'at'])) {
  const where = option === 'from' ? '--after, where it says when the new key begins' : option === 'at' ? '--retire, where it says when the key ends' : 'a key that is made or named';
  if (values[option] !== undefined && !TAKES[mode].includes(option)) stop(`--${option} means nothing ${mode === 'first' ? 'where a first key is made' : `with --${mode}`}: it belongs to ${where}${mode === 'after' && option === 'at' ? '. The time for --after is --from' : ''}`);
}
const now = timeOf(values.now, Date.now());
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
    out = retireSigningKey(readFileSync(values.retire, 'utf8'), kid, at, now);
    said = at <= now ? `${kid} is valid up to ${new Date(at).toISOString()} and can no longer sign` : `${kid} signs until ${new Date(at).toISOString()} and is valid up to then`;
  } else if (values.forget !== undefined) {
    if (values.kid === undefined) stop('--forget needs --kid, the earlier key that is left out');
    out = forgetSigningKey(readFileSync(values.forget, 'utf8'), kid, now);
    said = `${kid} is no longer among the earlier keys: what it signed does not verify with this value`;
  } else if (values.after !== undefined) {
    const made = changeSigningKeys(readFileSync(values.after, 'utf8'), { kid, now, ...(values.from === undefined ? {} : { from: timeOf(values.from, now) }) });
    out = made;
    const from = made.keys[0]?.notBefore ?? '';
    said = Date.parse(from) <= now ? `no key of the value could sign any more, so ${kid} begins to sign at once (${from}); put this value on every server now` : `${kid} begins to sign at ${from}; every server must have this value before then`;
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
const text = `${JSON.stringify(out)}\n`;
process.stdout.write(text);
if (said) console.error(`make-signing-key: ${said}`);
if (values.public === undefined) {
  // Azure Key Vault takes 25 KB for a secret, AWS Secrets Manager and Google Secret Manager 64 KB: see the guide for the sources.
  const bytes = Buffer.byteLength(text);
  console.error(`make-signing-key: the value is ${bytes} bytes long`);
  if (bytes > 20_000) console.error(`make-signing-key: WARNING: that is near or over what some secret stores take for one secret (25 KB in the smallest we know of). Leave out an earlier key of which nothing is kept any more with --forget, before the store refuses the value`);
}
