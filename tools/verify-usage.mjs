/**
 * Counts an exported ledger once more and holds every statement about a month against it. Needs
 * the export, the public keys to trust and nothing else: no database, no network.
 *
 * Usage: npm run verify:usage -- <export.jsonl> --keys <keys.json> [options]
 *   --keys <file>            public keys to trust, as for verify:ledger
 *   --trust-embedded-keys    use the keys inside the export; shows consistency only, not who made it
 *   --ledger <name>          the ledger the export must be of, such as tenant/demo-shop
 *   --lines                  also what the plan of each month makes of its figures: the lines of the invoice
 *   --json                   print the whole result as JSON
 * Exit code: 0 every statement is what the ledger holds, 1 one is not or the export does not verify, 2 the check could not be made.
 */
import { createReadStream, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { linesOf } from '@ameen/control-plane';
import { ExportVerifier, Recounter, wrongIn } from '@ameen/trust';

/** @typedef {import('@ameen/trust').Recount & { ledger: import('@ameen/trust').LedgerVerification, ok: boolean }} Checked */

/**
 * The export as it comes, line by line: each record goes to both checks.
 * @param {AsyncIterable<string> | Iterable<string>} lines
 * @param {import('@ameen/trust').ExportVerifierOptions} options
 * @returns {Promise<Checked>}
 */
export async function verifyUsage(lines, options) {
  const verifier = new ExportVerifier(options);
  const recounter = new Recounter();
  let first = true;
  for await (const line of lines) {
    verifier.line(line);
    if (line.trim() === '') continue;
    // The first is the header. A line that is no record is found by the verifier, and counts as nothing.
    if (!first) countLine(recounter, line);
    first = false;
  }
  const ledger = verifier.finish();
  const count = recounter.finish();
  return { ...count, ledger, ok: ledger.ok && count.ok };
}

/** @param {Recounter} recounter @param {string} line */
function countLine(recounter, line) {
  try {
    recounter.add(JSON.parse(line));
  } catch {
    // Whatever cannot be read is damage, and the verifier says so.
  }
}

/** @param {string} path */
async function* linesIn(path) {
  let rest = '';
  for await (const chunk of createReadStream(path, 'utf8')) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    yield* lines;
  }
  if (rest !== '') yield rest;
}

/** What a file says is somebody's text: no sign in it may end a line or move the cursor. @param {string} text */
const plain = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (sign) => `\\u{${/** @type {number} */ (sign.codePointAt(0)).toString(16)}}`);
/** @param {string} text */
const say = (text) => console.log(plain(text));

/** @param {import('@ameen/trust').Figures} figures */
function figuresText(figures) {
  const messages = Object.entries(figures.messages).map(([channel, count]) => `${channel} ${count}`).join(', ');
  return `${figures.conversations} conversations, ${figures.turns} turns, ${figures.actions} actions, ${figures.reads} reads, voice ${figures.heardMs + figures.spokenMs} ms, calls ${figures.callMs} ms; messages: ${messages || 'none'}; late: ${figures.late}, taken off: ${figures.takenOff}`;
}

/** @param {Checked} result @param {boolean} lines */
function print(result, lines) {
  for (const line of wrongIn(result.ledger)) say(line);
  for (const notice of result.notices) say(`note: ${notice}`);
  for (const { period, as, figures, sequence, set } of result.periods) {
    say(`${period}  ${as === 'closed' ? 'counted again and the same' : 'stated, not counted again'} (record ${sequence}): ${figuresText(figures)}`);
    if (!lines || !set?.plan) continue;
    const bill = linesOf(/** @type {import('@ameen/control-plane').Plan} */ (/** @type {unknown} */ (set.plan)), figures);
    for (const { what, used, included, above, price, amount } of bill.lines) say(`    ${what}: used ${used}, included ${included}, charged ${above} at ${price} = ${amount} ${bill.currency}`);
    say(`    total ${bill.total} ${bill.currency}, without tax`);
  }
  for (const { period, sequence, stated, counted } of result.wrong) say(`WRONG ${period} (record ${sequence})\n  stated:  ${figuresText(stated)}\n  counted: ${figuresText(counted)}`);
  for (const [period, figures] of Object.entries(result.open)) say(`${period}  not closed: ${figuresText(figures)}`);
  say(`verify-usage: ${result.ok ? 'VERIFIED' : 'NOT VERIFIED'} ${result.ledger.ledger || 'unknown ledger'}, ${result.periods.length} closed months, ${result.wrong.length} wrong${result.ledger.ok ? '' : '; the ledger itself does not verify'}`);
}

/** @returns {Promise<boolean>} */
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { keys: { type: 'string' }, 'trust-embedded-keys': { type: 'boolean', default: false }, ledger: { type: 'string' }, lines: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } } });
  const [file, ...rest] = positionals;
  if (!file || rest.length > 0) throw new Error('name one file: an exported ledger');
  if (!values.keys && !values['trust-embedded-keys']) throw new Error('give --keys <file> with the public keys to trust, or --trust-embedded-keys');
  const parsed = values.keys ? JSON.parse(readFileSync(values.keys, 'utf8')) : undefined;
  const keys = Array.isArray(parsed) ? parsed : parsed?.keys;
  if (values.keys && (!Array.isArray(keys) || keys.length === 0)) throw new Error('the file of keys holds none');
  const result = await verifyUsage(linesIn(file), { ...(values.keys ? { trustedKeys: keys } : { trustEmbeddedKeys: true }), ...(values.ledger === undefined ? {} : { expectLedger: values.ledger }) });
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else print(result, values.lines);
  return result.ok;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = (await main()) ? 0 : 1;
  } catch (error) {
    console.error(plain(`verify-usage: ${error instanceof Error ? error.message : String(error)}`));
    process.exitCode = 2;
  }
}
