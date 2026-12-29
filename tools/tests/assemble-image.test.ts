/** What is in the container image, and what is not. The image itself is built and run by tools/test-image.mjs. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { assemble } from '../assemble-image.mjs';
import { buildConsole } from '../build-console.mjs';
import { repoRoot } from './helpers.js';

const base = mkdtempSync(join(tmpdir(), 'ameen-image-'));
const out = join(base, 'app');
let files: string[] = [];

before(async () => {
  if (!existsSync(join(repoRoot, 'apps/console/dist/index.html'))) await buildConsole();
  assemble({ out });
  files = (readdirSync(out, { recursive: true }) as string[]).map((path) => path.replaceAll('\\', '/')).filter((path) => !path.startsWith('node_modules/@ameen/') && statSync(join(out, path)).isFile());
});
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

/** A process of the assembled tree, which knows nothing of this repository's own. */
function run(args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const { NODE_OPTIONS: _options, NODE_TEST_CONTEXT: _context, ...rest } = process.env;
  return spawnSync(process.execPath, [...args], { cwd: out, env: { ...rest, ...env }, encoding: 'utf8', timeout: 60_000 });
}

test('no source, no test, no tool of the builder, no key and nothing left lying about goes into the image', () => {
  assert.ok(files.length > 400, String(files.length));
  const outside = files.filter((path) => !path.startsWith('packs/'));
  assert.deepEqual(outside.filter((path) => /\.tsx?$|\.map$|\.test\.|(^|\/)tests?\/|\.tsbuildinfo$|(^|\/)\.[^/]+|\.(log|sqlite|env|pem|key)$/.test(path)), []);
  assert.deepEqual(files.filter((path) => /development-key\.json|signing-key\.json|demo/.test(path) && !path.startsWith('packs/')), [], 'neither a private key nor the demonstration');
  assert.deepEqual(files.filter((path) => /\.(js|mjs|json)$/.test(path) && !path.startsWith('node_modules/') && /"pkcs8"\s*:\s*"|BEGIN [A-Z ]*PRIVATE KEY/.test(readFileSync(join(out, path), 'utf8'))), []);
  for (const builder of ['typescript', 'vite', 'tsx', 'esbuild', 'react', 'rolldown', '@types']) assert.ok(!existsSync(join(out, 'node_modules', builder)), builder);
  assert.deepEqual(readdirSync(out).sort(), ['apps', 'dist', 'frameworks', 'node_modules', 'package.json', 'packages', 'packs', 'tools']);
});

test('a pack goes along whole, because its signature covers every file', () => {
  for (const pack of ['bank', 'generic', 'hospitality']) {
    const names = (root: string) => (readdirSync(join(root, 'packs', pack), { recursive: true }) as string[]).sort();
    assert.deepEqual(names(out), names(repoRoot));
  }
});

test('what is built into the console is on record, with its licence and without its code, and so is every library of a server', () => {
  const recorded = readdirSync(join(out, 'apps/console/node_modules'));
  assert.deepEqual(recorded.sort(), ['react', 'react-dom', 'scheduler']);
  for (const name of recorded) {
    const files = readdirSync(join(out, 'apps/console/node_modules', name));
    assert.ok(files.includes('package.json') && files.some((path) => /^licen[cs]e/i.test(path)), `${name}: ${files.join(' ')}`);
    assert.deepEqual(files.filter((path) => /\.[cm]?js$/.test(path)), []);
  }
});

test('nothing is copied out of a tree that is not built, or into a directory with something in it', () => {
  assert.throws(() => assemble({ out }), /is not empty/);
  const bare = join(base, 'bare');
  cpSync(join(repoRoot, 'packages/kernel/package.json'), join(bare, 'packages/kernel/package.json'));
  assert.throws(() => assemble({ out: join(base, 'other'), root: bare }), /packages\/kernel is not built/);
});

test('what is assembled starts, serves, answers its probe, and stops with 0', async () => {
  const { NODE_OPTIONS: _options, NODE_TEST_CONTEXT: _context, ...rest } = process.env;
  const port = String(20_000 + (process.pid % 20_000));
  const child = spawn(process.execPath, ['tools/serve.mjs'], { cwd: out, env: { ...rest, APP_ENV: 'development', STORE: 'memory', PORT: port, HOST: '127.0.0.1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let log = '';
  child.stderr?.on('data', (part: Buffer) => (log += part.toString()));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    for (let tries = 0; !log.includes('"server.started"'); tries += 1) {
      assert.ok(tries < 600 && child.exitCode === null, log);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.doesNotMatch(log, /not_built/);
    assert.equal(run(['tools/probe.mjs'], { PORT: port }).status, 0);
    assert.equal(run(['tools/probe.mjs', '/livez'], { PORT: port }).status, 0);
    assert.equal(run(['tools/probe.mjs', '/anything'], { PORT: port }).status, 1);
    child.send('shutdown');
    assert.equal(await exited, 0, log);
    assert.equal(run(['tools/probe.mjs'], { PORT: port }).status, 1, 'nobody answers any more');
  } finally {
    child.kill('SIGKILL');
  }
});

test('the programs that read documents and pictures have every file they need, and find the libraries for them', () => {
  const program = `
    import { READER_ENTRY, READER_FILES, PICTURE_ENTRY, PICTURE_FILES } from '@ameen/knowledge';
    import { existsSync } from 'node:fs';
    for (const file of [READER_ENTRY, ...READER_FILES, PICTURE_ENTRY, ...PICTURE_FILES]) if (!existsSync(file)) throw new Error(file);
    console.log(READER_FILES.length, PICTURE_FILES.length);`;
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', program.replaceAll('\n', ' ')], { cwd: join(out, 'packages/server'), encoding: 'utf8' });
  assert.equal(stdout.trim(), '2 6', stderr);
  const libraries = `for (const name of ['pdfjs-dist/legacy/build/pdf.mjs', 'pdfjs-dist/legacy/build/pdf.worker.mjs', 'pdfjs-dist/image_decoders/pdf.image_decoders.mjs', 'onnxruntime-web/wasm', 'pg']) await import(name);`;
  const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', libraries], { cwd: join(out, 'packages/knowledge'), encoding: 'utf8' });
  assert.equal(loaded.status, 0, loaded.stderr);
});

test('it does not start in production on what is made for a demonstration, and the demonstration is not there', () => {
  for (const name of ['backup', 'restore']) assert.match(run([`tools/${name}.mjs`], {}).stderr, /validation_failed: name one/);
  const refused = run(['tools/serve.mjs'], { APP_ENV: 'production' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /signingKeyRef|SIGNING_KEY_REF/);
  assert.notEqual(run(['tools/serve.mjs', '--demo'], { APP_ENV: 'development' }).status, 0);
});
