/** The program with which somebody tries the whole way on their own computer and without an account: a real process, its page to sign up on, and the page that shows the letters. Guide: docs/guides/trials.md. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { send } from '../lib/http-client.mjs';
import { ROOT } from './server-helpers.js';

async function started(t: TestContext): Promise<{ readonly api: { readonly host: string; readonly port: number }; readonly site: number }> {
  const environment: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'development', ROLE: 'all', HOST: '127.0.0.1', PORT: '0', STORE: 'memory', MODEL_PROVIDER: 'mock', LOG_LEVEL: 'error', PACKS_DIR: join(ROOT, 'packs') };
  for (const name of ['SETTINGS_PATH', 'READER_SOCKET', 'READ_WITHOUT_WALLS', 'SIGNING_KEY_REF', 'PACKS_TRUSTED_KEYS', 'MODEL_ROUTES', 'NODE_TEST_CONTEXT']) delete environment[name];
  const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
  const child = spawn(process.execPath, [...flags, join(ROOT, 'tools/serve.mjs'), '--demo', '--sign-up', '--site-port', '0'], { cwd: ROOT, env: environment, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ended = new Promise((resolve) => void child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await ended;
  });
  return Promise.race([new Promise<any>((resolve) => void child.once('message', resolve)), ended.then((code) => Promise.reject(new Error(`it did not start: ${String(code)}`)))]);
}

test('npm run start:sign-up: the first page leads to the page to sign up on and to the letters, and the link in a letter leads into a trial of this server', { timeout: 180_000 }, async (t) => {
  const { api, site } = await started(t);
  const at = (path: string) => send({ host: '127.0.0.1', port: site }, 'localhost', path);
  const form = { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'null' };
  const first = (await at('/')).text;
  const page = new URL(/href="(http:[^"]*\/sign-up)"/.exec(first)?.[1] ?? '');
  assert.equal(page.host, `try.localhost:${api.port}`);
  assert.match(first, /href="\/letters"/);
  assert.match((await at('/letters')).text, /There is none yet/);
  assert.match((await send(api, page.host, '/sign-up?lang=en')).text, /Your e-mail address/);

  const asked = await send(api, page.host, '/sign-up', { body: 'address=visitor.one%40visitors.example&pack=bank&lang=en', headers: form });
  assert.equal(asked.status, 200, asked.text);
  const cookie = String(asked.headers['set-cookie']?.[0]).split(';', 1)[0] as string;
  // The letter goes out after the page has answered.
  let letter: URL | undefined;
  for (const end = Date.now() + 30_000; !letter; await new Promise((resolve) => setTimeout(resolve, 50))) {
    assert.ok(Date.now() < end, 'no letter');
    const found = /<a href="(http:[^"]*code=[\w-]+)"/.exec((await at('/letters')).text)?.[1];
    letter = found === undefined ? undefined : new URL(found);
  }
  assert.equal(letter.host, page.host, 'the link leads to this server');
  const opened = await send(api, letter.host, letter.pathname, { body: `code=${letter.searchParams.get('code')}&lang=en`, headers: { ...form, cookie } });
  assert.equal(opened.status, 303, opened.text);
  const trial = new URL(String(opened.headers.location));
  assert.match(trial.host, new RegExp(`^trial-[a-z0-9]+\\.trials\\.localhost:${api.port}$`));
  assert.equal((await send(api, trial.host, `${trial.pathname}${trial.search}`)).status, 200);
});
