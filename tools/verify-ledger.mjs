/**
 * Offline verification of an exported ledger. It reads two files and nothing else: the export
 * (JSON lines, as `ledger.export` writes them) and the public keys to trust. No database, no
 * network, no configuration of the platform is needed or read.
 *
 * Usage: npm run verify:ledger -- <export.jsonl> --keys <keys.json> [options]
 *        node tools/verify-ledger.mjs ... where the packages are already built
 *   --keys <file>            public keys to trust: a JSON array of { alg, kid, spki }, or { "keys": [...] }
 *   --trust-embedded-keys    use the keys inside the export; shows consistency only, not who made it
 *   --ledger <name>          the ledger the export must be of, such as tenant/demo-shop
 *   --min-sequence <n>       the export must reach at least this record
 *   --require <algs>         signature algorithms every signature must carry (default ed25519)
 *   --json                   print the whole result as JSON
 * Exit code: 0 verified, 1 not verified, 2 the check could not be made.
 */
import { createReadStream, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ExportVerifier } from '@ameen/trust';

/** @param {string} message */
function unusable(message) {
  console.error(`verify-ledger: ${message}`);
  process.exit(2);
}

/**
 * @param {string} path
 * @returns {import('@ameen/kernel').PublicKeyRecord[]}
 */
function readKeys(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const keys = Array.isArray(parsed) ? parsed : parsed?.keys;
  if (!Array.isArray(keys) || keys.length === 0) throw new Error(`${path} holds no keys`);
  return keys;
}

/** @returns {{ file: string, json: boolean, options: import('@ameen/trust').ExportVerifierOptions }} */
function readArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      keys: { type: 'string' },
      'trust-embedded-keys': { type: 'boolean', default: false },
      ledger: { type: 'string' },
      'min-sequence': { type: 'string' },
      require: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const [file, ...rest] = positionals;
  if (!file || rest.length > 0) throw new Error('name one export file');
  if (!values.keys && !values['trust-embedded-keys']) throw new Error('give --keys <file> with the public keys to trust, or --trust-embedded-keys');
  const minSequence = values['min-sequence'] === undefined ? undefined : Number(values['min-sequence']);
  if (minSequence !== undefined && (!Number.isSafeInteger(minSequence) || minSequence < 1)) throw new Error('--min-sequence must be a positive whole number');
  return {
    file,
    json: values.json,
    options: {
      ...(values.keys ? { trustedKeys: readKeys(values.keys) } : { trustEmbeddedKeys: true }),
      ...(values.ledger === undefined ? {} : { expectLedger: values.ledger }),
      ...(minSequence === undefined ? {} : { minSequence }),
      ...(values.require === undefined ? {} : { requireAlgorithms: /** @type {import('@ameen/kernel').SignatureAlgorithm[]} */ (values.require.split(',').map((alg) => alg.trim())) }),
    },
  };
}

/** @param {import('@ameen/trust').LedgerVerification} result */
function print(result) {
  for (const notice of result.notices) console.log(`note: ${notice}`);
  for (const { code, sequence, detail } of result.accepted) console.log(`accepted by a signed recovery: ${code} at record ${sequence}: ${detail}`);
  for (const { code, sequence, detail } of result.findings) console.error(`${code}${sequence === undefined ? '' : ` at record ${sequence}`}: ${detail}`);
  const span = `${result.ledger || 'unknown ledger'}, records ${result.firstSequence} to ${result.lastSequence}`;
  const counts = `${result.records} records, ${result.checkpoints} checkpoints, ${result.receipts} receipts, ${result.purges} purges`;
  if (result.ok) console.log(`verify-ledger: VERIFIED ${span} (${counts})`);
  else console.error(`verify-ledger: NOT VERIFIED ${span} (${counts}); ${result.findings.length} finding${result.findings.length === 1 ? '' : 's'}`);
}

let file = '';
let json = false;
/** @type {ExportVerifier | undefined} */
let verifier;
try {
  const read = readArguments();
  ({ file, json } = read);
  verifier = new ExportVerifier(read.options);
} catch (error) {
  unusable(error instanceof Error ? error.message : String(error));
}

try {
  // Lines end with a line feed and nothing else. U+2028 and U+2029, which some line readers also
  // split on, may stand inside a JSON text.
  let rest = '';
  for await (const chunk of createReadStream(file, 'utf8')) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) verifier?.line(line);
  }
  if (rest !== '') verifier?.line(rest);
} catch (error) {
  unusable(`cannot check ${file}: ${error instanceof Error ? error.message : String(error)}`);
}
const result = verifier?.finish();
if (!result) unusable('nothing was verified');
else {
  if (json) console.log(JSON.stringify(result, null, 2));
  else print(result);
  process.exitCode = result.ok ? 0 : 1;
}
