/** The program with which somebody tries a call without an account: a real process, its page with a telephone, and nothing else. Guide: docs/guides/telephone.md. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { send, type Answer, type Call } from '../lib/http-client.mjs';
import { ROOT } from './server-helpers.js';

async function started(t: TestContext, more: readonly string[] = []): Promise<{ readonly api: { readonly host: string; readonly port: number }; readonly site: number }> {
  const environment: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'development', ROLE: 'all', HOST: '127.0.0.1', PORT: '0', STORE: 'memory', MODEL_PROVIDER: 'mock', LOG_LEVEL: 'error', PACKS_DIR: join(ROOT, 'packs') };
  for (const name of ['SETTINGS_PATH', 'READER_SOCKET', 'READ_WITHOUT_WALLS', 'SIGNING_KEY_REF', 'PACKS_TRUSTED_KEYS', 'MODEL_ROUTES', 'NODE_TEST_CONTEXT']) delete environment[name];
  const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
  const child = spawn(process.execPath, [...flags, join(ROOT, 'tools/serve.mjs'), '--demo', '--call', ...more, '--site-port', '0'], { cwd: ROOT, env: environment, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ended = new Promise((resolve) => void child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await ended;
  });
  return Promise.race([new Promise<any>((resolve) => void child.once('message', resolve)), ended.then((code) => Promise.reject(new Error(`it did not start: ${String(code)}`)))]);
}

test('somebody without an account calls from the page, agrees, signs in with the digits of the site, and has an order cancelled once; the page says what is made up', { timeout: 180_000 }, async (t) => {
  const { api, site } = await started(t);
  const at = (path: string, call?: Call): Promise<Answer> => send({ host: '127.0.0.1', port: site }, 'localhost', path, call);
  let id: string | undefined;
  const act = async (body: object, tenant = 'demo-shop'): Promise<{ text: string; ended: boolean; speaks: boolean; again?: number }> => {
    const { status, json, text } = await at(`/call/${tenant}`, { body: { ...(id === undefined ? {} : { call: id }), ...body } });
    assert.equal(status, 200, text);
    id = json.call;
    return { ...json, text: json.said.map((one: { text: string }) => one.text).join('\n') };
  };

  const page = (await at('/call/demo-shop')).text;
  for (const said of [/What is made up/, /no speech is recognised here/, /answers with a tone in place of a voice, and understands nothing/]) assert.match(page, said);
  assert.match((await at('/call/demo-shop?lang=ar')).text, /ما هو مصطنع/);
  assert.match((await at('/')).text, /\/call\/demo-shop/);

  const first = await act({ do: 'dial' });
  assert.match(first.text, /automated assistant[\s\S]*press 1/);
  assert.equal(first.speaks, false);
  assert.equal((await at('/call/demo-shop', { body: { call: id, do: 'say', text: 'hello' } })).status, 400, 'nobody listens to words yet');
  assert.equal((await act({ do: 'press', keys: '1' })).speaks, true);
  assert.match((await act({ do: 'say', text: 'what are your opening hours', certainty: 0.95 })).text, /09:00/);
  assert.match((await act({ do: 'press', keys: '9' })).text, /I am on the telephone/);

  const token = (await at('/token/demo-shop', { method: 'POST', body: '' })).text;
  const host = `demo-shop.localhost:${api.port}`;
  const opened = await send(api, host, '/v1/disclosure', { body: {}, token });
  assert.match(String(opened.json.telephone?.number), /^999/, 'a number that nobody has');
  assert.ok(opened.json.voice, 'and the chat can be spoken to');
  const { digits } = (await send(api, host, '/v1/calls/code', { body: {}, token })).json;
  assert.match((await act({ do: 'press', keys: digits })).text, /You are signed in for this call/);
  await act({ do: 'say', text: 'cancel order DS-20417', certainty: 0.95 });
  assert.match((await act({ do: 'say', text: 'yes', certainty: 0.3 })).text, /did not hear a clear answer/);
  assert.match((await act({ do: 'say', text: 'yes, confirm', certainty: 0.95 })).text, /cancelled/i);
  assert.equal((await act({ do: 'again' })).again, 200);
  assert.equal((await act({ do: 'hangUp' })).ended, true);

  // Off in the other tenants, as in every new one: the page says so with what is needed to turn it on, and no secret.
  const other = await act({ do: 'dial' }, 'demo-hotel');
  assert.deepEqual([other.text, other.ended], ['', true]);
  const off = (await at('/call/demo-hotel')).text;
  assert.match(off, /env:demo-hotel_CALL_SIGNATURE/);
  assert.match(off, /this tenant takes no calls/);
  assert.doesNotMatch(off, /Speaking in the chat/);
  // Another page of the browser cannot call here.
  assert.equal((await at('/call/demo-shop', { method: 'POST', body: JSON.stringify({ do: 'dial' }), headers: { 'content-type': 'text/plain' } })).status, 400);
});

test('the same program with a line in the form of Telnyx: a request signed its way is answered its way, and the page gives the public key for the console', { timeout: 180_000 }, async (t) => {
  const { site } = await started(t, ['--telnyx']);
  const at = (path: string, body?: object): Promise<Answer> => send({ host: '127.0.0.1', port: site }, 'localhost', path, body && { body });
  const first = (await at('/call/demo-shop', { do: 'dial' })).json;
  assert.match(first.said[0].text, /automated assistant/);
  assert.equal((await at('/call/demo-shop', { call: first.call, do: 'press', keys: '1' })).json.speaks, true);
  const heard = (await at('/call/demo-shop', { call: first.call, do: 'say', text: 'what are your opening hours', certainty: 0.95 })).json;
  assert.match(heard.said.map((one: { text: string }) => one.text).join(' '), /09:00/);
  const page = (await at('/call/demo-hotel')).text;
  assert.match(page, /publicKey: <code dir="ltr">[A-Za-z0-9+/]{43}=</);
  assert.doesNotMatch(page, /CALL_SIGNATURE/);
});
