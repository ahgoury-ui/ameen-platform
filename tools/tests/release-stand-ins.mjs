/**
 * Loaded before a program of tools/release: in the place of cosign, grype, oras, helm, kubectl and the shell stand these,
 * so that the program itself is tried, as it is, on any machine. What they answer is in the file STAND_INS; each
 * call goes, one line of JSON, into the file CALLS.
 */
import childProcess from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

/** @type {Record<string, any>} */
const told = JSON.parse(readFileSync(String(process.env['STAND_INS']), 'utf8'));
const calls = String(process.env['CALLS']);
const real = childProcess.spawnSync;
const PLANTED = `sha256:${'9'.repeat(64)}`;
/** @param {string} stdout */
const well = (stdout = '') => ({ status: 0, stdout, stderr: '' });
/** @param {string} stderr */
const badly = (stderr) => ({ status: 1, stdout: '', stderr });
/** What follows a word. @param {string[]} args @param {string} word */
const after = (args, word) => String(args[args.indexOf(word) + 1]);

/** @param {string[]} args */
function oras(args) {
  const name = String(args.at(-1));
  if (args[0] === 'resolve') {
    if (name.endsWith(':planted')) return well(PLANTED);
    if (name.includes('@')) return well(name.split('@')[1]);
    if (name.endsWith(':release')) return well(told['index']);
    // `takenLate`: somebody else was there while this one copied.
    if (told['takenLate']?.[name] && readFileSync(calls, 'utf8').includes('"oras","cp"')) return well(told['takenLate'][name]);
    return told['taken']?.[name] ? well(told['taken'][name]) : badly(told['silent'] ? 'denied: who are you' : `${name}: not found`);
  }
  if (args[0] === 'manifest' && args[1] === 'fetch') return well(JSON.stringify(name.endsWith(told['index']) ? { manifests: ['amd64', 'arm64'].map((architecture) => ({ digest: told[architecture], platform: { os: 'linux', architecture } })) } : { mediaType: 'm', config: { digest: 'c' }, layers: [] }));
  if (args[0] === 'blob' && args[1] === 'fetch') return well(JSON.stringify({ rootfs: { diff_ids: [] }, history: [] }));
  return well();
}

/** @param {string[]} args */
function grype(args) {
  if (args.includes('update')) return well();
  const digest = String(args.find((one) => one.startsWith('registry:'))).split('@')[1];
  /** @param {string} name @param {string} version */
  const weak = (name, version) => ({ vulnerability: { id: `CVE-of-${name}`, severity: 'Critical', fix: { state: 'fixed', versions: ['9'] } }, artifact: { name, version } });
  const matches = digest === PLANTED ? (told['blind'] ? [] : [weak('lodash', '4.17.4')]) : digest === told['weak'] ? [weak('left-pad', '1.0.0')] : [];
  return well(JSON.stringify({ matches, ignoredMatches: [], source: { target: { manifestDigest: digest } }, distro: { name: 'debian' }, descriptor: { db: { status: { built: new Date().toISOString() } } } }));
}

/** @param {string[]} args @param {string} cwd */
function cosign(args, cwd) {
  if (args[0] === 'generate-key-pair') for (const kind of ['key', 'pub']) writeFileSync(join(cwd, `${after(args, '--output-key-prefix')}.${kind}`), 'x');
  return well();
}

/** The commands of the guide, as a customer's shell would end with them. @param {string} text @param {string} cwd */
function sh(text, cwd) {
  if (text.includes('helm upgrade')) return well('upgraded');
  const at = text.includes('releases/download') ? join(cwd, `ameen-${told['version']}`) : cwd;
  if (at !== cwd) mkdirSync(at);
  if (text.includes('cosign')) {
    if (told['refused']) return badly('Error: no signatures found');
    if (at === cwd) {
      const noticed = /** @type {const} */ ([
        ['file', readFileSync(join(at, 'pack-keys.json'), 'utf8') !== '{}', 'pack-keys.json: FAILED'],
        ['sums', readFileSync(join(at, 'SHA256SUMS'), 'utf8') !== 'sums', 'Error: sums'],
        ['foreign', text.includes(PLANTED) && readFileSync(calls, 'utf8').includes('"cosign","sign"'), 'Error: another key'],
        ['changed', text.includes(PLANTED) && !readFileSync(calls, 'utf8').includes('"cosign","sign"'), 'no signatures found'],
        ['signer', text.includes('foreign.pub'), 'Error: another key'],
      ]).find(([, is]) => is);
      if (noticed && told['unnoticed'] !== noticed[0]) return badly(noticed[2]);
    }
  }
  if (text.includes('helm pull')) {
    mkdirSync(join(at, 'deploy/helm/ameen'), { recursive: true });
    writeFileSync(join(at, 'deploy/helm/ameen/values.yaml'), `image:\n  name: ${told['image']}\n  digest: ${told['chartFor'] ?? told['index']}\n`);
  }
  return well('it is whole and signed');
}

/** @param {string} program @param {string[]} args @param {any} options */
function standIn(program, args, options) {
  if (program === 'sha256sum' && process.platform !== 'win32') return real(program, args, options);
  appendFileSync(calls, `${JSON.stringify([program, ...args])}\n`);
  if (program === 'oras') return oras(args);
  if (program === 'grype') return grype(args);
  if (program === 'cosign') return cosign(args, options?.cwd ?? '.');
  if (program === 'sh') return sh(String(args.at(-1)), options.cwd);
  if (program === 'kubectl') return well(JSON.stringify(told['services']));
  if (program === 'sha256sum') return well(`${'5'.repeat(64)}  x`);
  if (program === 'tar') return writeFileSync(after(args, '--file'), 'x'), well();
  if (program === 'git') return badly('no git in this test');
  throw new Error(`nobody stands in for ${program}`);
}
childProcess.spawnSync = /** @type {any} */ (standIn);
syncBuiltinESMExports();
