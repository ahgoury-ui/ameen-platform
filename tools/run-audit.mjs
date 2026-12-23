/**
 * Dependency audit of everything that ships (development dependencies excluded).
 * An unreachable registry is reported as skipped, unless AUDIT_REQUIRE_ONLINE=1 (set in CI).
 * Usage: node tools/run-audit.mjs [--root <dir>]
 */
import { spawnSync } from 'node:child_process';
import { rootFromArgs } from './lib/files.mjs';

const LEVEL = 'high';
/** `--no-offline`: in npm's offline mode an audit contacts nobody and claims to have found nothing. */
const COMMAND = `audit --omit=dev --audit-level=${LEVEL} --json --no-offline --fetch-retries=0 --fetch-timeout=30000`;
const NETWORK_FAILURE =
  /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ERR_SOCKET_TIMEOUT)\b|network timeout/;

/** @param {string} root */
function npmAudit(root) {
  /** @type {import('node:child_process').SpawnSyncOptionsWithStringEncoding} */
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  const npm = process.env['npm_execpath'];
  // Under `npm run`, call npm's script directly; otherwise go through the shell, as npm is a .cmd file on Windows.
  return npm?.endsWith('npm-cli.js')
    ? spawnSync(process.execPath, [npm, ...COMMAND.split(' ')], options)
    : spawnSync(`npm ${COMMAND}`, { ...options, shell: true });
}

/** @param {string} text */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * @param {string} message
 * @param {number} exitCode
 */
function finish(message, exitCode) {
  if (exitCode === 0) console.log(`dependency audit: ${message}`);
  else console.error(`dependency audit: ${message}`);
  process.exitCode = exitCode;
}

const { status, stdout, stderr } = npmAudit(rootFromArgs());
const result = parseJson(stdout);
const counts = result?.metadata?.vulnerabilities;

if (counts) {
  const summary = ['critical', 'high', 'moderate', 'low'].map((level) => `${counts[level]} ${level}`).join(', ');
  if (status === 0) {
    finish(`no ${LEVEL} or critical vulnerabilities (${summary})`, 0);
  } else {
    for (const { name, severity } of Object.values(result.vulnerabilities)) console.error(`${name}: ${severity}`);
    finish(`vulnerabilities found (${summary})`, 1);
  }
} else if (NETWORK_FAILURE.test(result?.message ?? stderr)) {
  const required = process.env['AUDIT_REQUIRE_ONLINE'] === '1';
  finish(required ? 'the registry is unreachable and this environment requires the audit' : 'skipped: offline', required ? 1 : 0);
} else {
  console.error(stderr || stdout);
  finish('npm audit could not complete', 1);
}
