/** The end-to-end script for every demo tenant against a real process, offline; and the tools a deployment starts with. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runEndToEnd } from '../run-e2e.mjs';
import { Node, freePort } from './rolling-nodes.js';
import { ROOT, worldOf } from './server-helpers.js';

const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
const tool = (name: string, args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [...flags, join(ROOT, 'tools', name), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } });

test('a customer of each demo tenant: the page of the site, a look, a change declined, a change confirmed once; two members of staff in the console; a document that comes and goes; and two systems connected with the wizard', async () => {
  assert.ok(existsSync(join(ROOT, 'apps/widget/dist/frame.js')), 'the widget is not built: run npm run typecheck first');
  assert.ok(existsSync(join(ROOT, 'apps/console/dist/index.html')), 'the console is not built: run npm run build:console first');
  const lines = await runEndToEnd();
  assert.deepEqual(lines.map((line) => line.split(':', 1)[0]), ['demo-bank', 'demo-hotel', 'demo-shop', 'demo-clinic', 'console', 'knowledge', 'wizard']);
});

test('the demo is refused in production', () => {
  const { status, stderr } = tool('serve.mjs', ['--demo'], { APP_ENV: 'production' });
  assert.equal(status, 1);
  assert.match(stderr, /refused in production/);
});

test('a key made for the ledger is one the server starts with', async (t) => {
  const made = tool('make-signing-key.mjs', ['--kid', 'ledger-7']);
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stderr, /ledger-7/);
  assert.equal(JSON.parse(made.stdout).some((key: { pkcs8?: string }) => made.stderr.includes(String(key.pkcs8))), false, 'the key itself is printed once, to the output only');
  const world = await worldOf(t, { config: { trust: { signingKeyRef: 'env:SIGNING_KEY' } }, server: { environment: { SIGNING_KEY: made.stdout } } });
  assert.equal(world.log.some(({ event }) => event === 'trust.signing_key.temporary'), false);
  assert.equal(tool('make-signing-key.mjs', ['--kid', 'a b']).status, 1);
  // The command an operator runs finds it in its environment.
  const node = new Node(await freePort(), { ...process.env, APP_ENV: 'test', STORE: 'memory', PACKS_DIR: join(ROOT, 'packs'), SIGNING_KEY_REF: 'env:SIGNING_KEY', SIGNING_KEY: made.stdout });
  t.after(() => node.kill());
  await node.start();
  assert.equal(await node.stop(), 0);
  assert.doesNotMatch(node.log.join(''), /signing_key.temporary/);
});
