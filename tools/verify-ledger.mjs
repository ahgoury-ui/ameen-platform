/**
 * Offline verification of what leaves the platform: an exported ledger (JSON lines, as
 * `ledger.export` writes them), a pack of evidence or the archive of a tenant (a tar file). It reads
 * the files it is given and the public keys to trust. No database, no network, no configuration of
 * the platform is needed or read.
 *
 * Usage: npm run verify:ledger -- <export.jsonl or pack.tar> --keys <keys.json> [options]
 *        node tools/verify-ledger.mjs ... where the packages are already built
 *   --keys <file>            public keys to trust: a JSON array of { alg, kid, spki }, or { "keys": [...] }
 *   --trust-embedded-keys    use the keys inside the export; shows consistency only, not who made it
 *   --against <export.jsonl> for a pack of evidence: every record in it must be one of this exported ledger, and the
 *                            exported ledger must hold no record with a number the pack names as missing
 *   --ledger <name>          the ledger the export must be of, such as tenant/demo-shop
 *   --min-sequence <n>       the export, or the ledger in an archive, must reach at least this record
 *   --require <algs>         signature algorithms every signature must carry (default ed25519)
 *   --json                   print the whole result as JSON
 * Exit code: 0 verified, 1 not verified, 2 the check could not be made.
 */
import { closeSync, createReadStream, openSync, readFileSync, readSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ExportVerifier, compareMissing, compareRecords, runsSaid, verifyParcel, wrongIn } from '@ameen/trust';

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

/** @returns {{ file: string, json: boolean, against: string | undefined, options: import('@ameen/trust').ExportVerifierOptions }} */
function readArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      keys: { type: 'string' },
      'trust-embedded-keys': { type: 'boolean', default: false },
      against: { type: 'string' },
      ledger: { type: 'string' },
      'min-sequence': { type: 'string' },
      require: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const [file, ...rest] = positionals;
  if (!file || rest.length > 0) throw new Error('name one file: an exported ledger, a pack of evidence or an archive');
  if (!values.keys && !values['trust-embedded-keys']) throw new Error('give --keys <file> with the public keys to trust, or --trust-embedded-keys');
  const minSequence = values['min-sequence'] === undefined ? undefined : Number(values['min-sequence']);
  if (minSequence !== undefined && (!Number.isSafeInteger(minSequence) || minSequence < 1)) throw new Error('--min-sequence must be a positive whole number');
  return {
    file,
    json: values.json,
    against: values.against,
    options: {
      ...(values.keys ? { trustedKeys: readKeys(values.keys) } : { trustEmbeddedKeys: true }),
      ...(values.ledger === undefined ? {} : { expectLedger: values.ledger }),
      ...(minSequence === undefined ? {} : { minSequence }),
      ...(values.require === undefined ? {} : { requireAlgorithms: /** @type {import('@ameen/kernel').SignatureAlgorithm[]} */ (values.require.split(',').map((alg) => alg.trim())) }),
    },
  };
}

/**
 * What a file says is somebody's text. No sign in it may end a line, move the cursor or turn the
 * direction, so that nothing in a file can write a verdict of its own.
 * @param {string} text
 */
const plain = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (sign) => `\\u{${/** @type {number} */ (sign.codePointAt(0)).toString(16)}}`);
/** @param {string} text */
const say = (text) => console.log(plain(text));
/** @param {string} text */
const complain = (text) => console.error(plain(text));
/** The same in JSON, which leaves some of these signs as they are. @param {unknown} result */
const sayJson = (result) => console.log(JSON.stringify(result, null, 2).replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`));

/** @param {import('@ameen/trust').LedgerVerification} result @param {boolean} [inside] in a parcel, which has a verdict of its own */
function print(result, inside = false) {
  for (const notice of result.notices) say(`note: ${notice}`);
  for (const { code, sequence, detail } of result.accepted) say(`accepted by a signed recovery: ${code} at record ${sequence}: ${detail}`);
  // The findings one by one, then the runs that hold more than is listed: the verdict counts both.
  for (const line of wrongIn(result)) complain(line);
  const unlisted = (result.runs ?? []).reduce((sum, run) => sum + run.unlisted, 0);
  const found = `${result.findings.length} finding${result.findings.length === 1 ? '' : 's'}${unlisted > 0 ? ` listed one by one, and ${unlisted} more in the runs` : ''}`;
  const span = `${result.ledger || 'unknown ledger'}, records ${result.firstSequence} to ${result.lastSequence}`;
  const counts = `${result.records} records, ${result.checkpoints} checkpoints, ${result.receipts} receipts, ${result.purges} purges`;
  if (inside) (result.ok ? say : complain)(`the ledger inside ${result.ok ? 'holds together' : 'does not hold'}: ${span} (${counts})`);
  else if (result.ok) say(`verify-ledger: VERIFIED ${span} (${counts})`);
  else complain(`verify-ledger: NOT VERIFIED ${span} (${counts}); ${found}`);
}

/** @param {import('@ameen/trust').ParcelVerification} result @param {boolean} against */
function printParcel(result, against) {
  for (const notice of result.notices) say(`note: ${notice}`);
  for (const { code, detail } of result.findings) complain(`${code}: ${detail}`);
  const about = Object.entries(result.about).filter(([, value]) => typeof value === 'string' || typeof value === 'number').map(([name, value]) => `${name} ${value}`).join(', ');
  const span = `${result.kind || 'unknown parcel'} of ${result.tenantId || 'nobody known'}, made ${result.madeAt || 'at no known time'} (${result.files} files; ${about})`;
  if (result.ledger) print(result.ledger, true);
  if (!result.ok) return complain(`verify-ledger: NOT VERIFIED ${span}; ${result.findings.length} finding${result.findings.length === 1 ? '' : 's'}`);
  say(`verify-ledger: VERIFIED ${span}`);
  if (result.kind !== 'evidence') return;
  say(against ? 'note: every record in it is one of the exported ledger' : 'note: its records are masked. That each is one of the ledger is shown only with --against <export.jsonl>');
  if (result.missing.length === 0) return;
  say(against ? 'note: the exported ledger verifies and holds no record with the numbers the pack names as missing: it shows what a recovery accepted as lost' : 'note: it names records as missing. That the ledger holds none of them is NOT shown here: check with --against <export.jsonl>');
}

/**
 * Lines end with a line feed and nothing else. U+2028 and U+2029, which some line readers also
 * split on, may stand inside a JSON text.
 * @param {string} path
 * @param {(line: string) => void} take
 */
async function eachLine(path, take) {
  let rest = '';
  for await (const chunk of createReadStream(path, 'utf8')) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) take(line);
  }
  if (rest !== '') take(rest);
}

/** A parcel of files begins with the header of its first one; an exported ledger with a line of JSON. @param {string} path */
function isParcel(path) {
  const start = Buffer.alloc(262);
  const file = openSync(path, 'r');
  try {
    readSync(file, start, 0, start.length, 0);
  } finally {
    closeSync(file);
  }
  return start.toString('latin1', 257, 262) === 'ustar';
}

/**
 * @param {string} path
 * @param {import('@ameen/trust').ExportVerifierOptions} options
 * @param {(line: string) => void} [seen]
 */
async function checkExport(path, options, seen = () => undefined) {
  const verifier = new ExportVerifier(options);
  await eachLine(path, (line) => {
    verifier.line(line);
    seen(line);
  });
  return verifier.finish();
}

/** Every record of a pack is held against an exported ledger, which is checked for itself first. @param {ReturnType<typeof readArguments>} read */
async function checkParcel({ file, against, options }) {
  const { expectLedger, ...asked } = options;
  const result = await verifyParcel(createReadStream(file), asked);
  const findings = [...result.findings];
  if (expectLedger !== undefined && expectLedger !== `tenant/${result.tenantId}`) findings.push({ code: 'ledger_invalid', detail: `it is of ${result.tenantId || 'nobody known'} and not of ${expectLedger}` });
  if (against !== undefined) {
    /** @type {{ sequence: number, hash: unknown }[]} */
    const wanted = [];
    /** @type {number[]} */
    const held = [];
    const named = (/** @type {number} */ sequence) => result.missing.some(({ from, through }) => sequence >= from && sequence <= through);
    const exported = await checkExport(against, { ...options, expectLedger: `tenant/${result.tenantId}` }, (line) => {
      const record = lineOf(line);
      if (record && result.records.has(record.sequence)) wanted.push(record);
      if (record && named(record.sequence)) held.push(record.sequence);
    });
    if (!exported.ok) findings.push({ code: 'ledger_invalid', detail: `the export to hold it against does not verify: ${[...exported.findings.map(({ detail }) => detail), ...runsSaid(exported)].slice(0, 3).join('; ')}` });
    findings.push(...compareRecords(result.records, wanted), ...compareMissing(result.missing, exported, held));
  }
  if (findings.length === 0 && options.minSequence !== undefined && !result.ledger && against === undefined) throw new Error('--min-sequence is asked of a whole ledger, and there is none in this file; name an exported one with --against');
  return { ...result, ok: findings.length === 0, findings };
}

/** @param {string} line @returns {{ sequence: number, hash: unknown } | undefined} */
function lineOf(line) {
  try {
    const { sequence, hash } = JSON.parse(line);
    return Number.isSafeInteger(sequence) && typeof hash === 'object' ? { sequence, hash } : undefined;
  } catch {
    return undefined;
  }
}

/** @returns {Promise<boolean>} */
async function main() {
  const read = readArguments();
  if (!isParcel(read.file)) {
    if (read.against !== undefined) throw new Error('--against is for a pack of evidence, and this is an exported ledger');
    const result = await checkExport(read.file, read.options);
    if (read.json) sayJson(result);
    else print(result);
    return result.ok;
  }
  const { records, ...result } = await checkParcel(read);
  if (read.json) sayJson({ ...result, records: records.size });
  else printParcel({ ...result, records }, read.against !== undefined);
  return result.ok;
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  complain(`verify-ledger: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
