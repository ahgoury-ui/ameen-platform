/** The program with which somebody tries the WhatsApp channel without an account: a real process, its page with a telephone, and nothing else. Guide: docs/guides/whatsapp.md. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { send, type Answer, type Call } from '../lib/http-client.mjs';
import { ROOT } from './server-helpers.js';

const NUMBER = '15550001001';
interface Seen { readonly mine: boolean; readonly id: string; readonly text: string; readonly url?: string; readonly choices?: readonly { readonly id: string; readonly title: string }[] }

async function started(t: TestContext): Promise<{ readonly api: { readonly host: string; readonly port: number }; readonly site: number }> {
  const environment: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'development', ROLE: 'all', HOST: '127.0.0.1', PORT: '0', STORE: 'memory', MODEL_PROVIDER: 'mock', LOG_LEVEL: 'error', PACKS_DIR: join(ROOT, 'packs') };
  for (const name of ['SETTINGS_PATH', 'READER_SOCKET', 'READ_WITHOUT_WALLS', 'SIGNING_KEY_REF', 'PACKS_TRUSTED_KEYS', 'MODEL_ROUTES', 'NODE_TEST_CONTEXT']) delete environment[name];
  const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
  const child = spawn(process.execPath, [...flags, join(ROOT, 'tools/serve.mjs'), '--demo', '--whatsapp', '--site-port', '0'], { cwd: ROOT, env: environment, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ended = new Promise((resolve) => void child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await ended;
  });
  return Promise.race([new Promise<any>((resolve) => void child.once('message', resolve)), ended.then((code) => Promise.reject(new Error(`it did not start: ${String(code)}`)))]);
}

test('somebody without an account writes on the page, presses, signs in by the link, and has an order cancelled once; what the provider does twice or loses changes nothing', { timeout: 180_000 }, async (t) => {
  const { api, site } = await started(t);
  const at = (path: string, call?: Call): Promise<Answer> => send({ host: '127.0.0.1', port: site }, 'localhost', path, call);
  const seen = async (tenant = 'demo-shop'): Promise<readonly Seen[]> => (await at(`/phone/${tenant}/messages?number=${NUMBER}`)).json.items;
  const given = async (): Promise<readonly Seen[]> => (await seen()).filter(({ mine }) => !mine);
  /** Does something on the telephone and waits for what comes back. */
  const act = async (body: object, expected = 1): Promise<Seen> => {
    const before = (await given()).length;
    assert.deepEqual((await at('/phone/demo-shop', { body: { number: NUMBER, ...body } })).json, { status: 200 });
    for (const end = Date.now() + 30_000; (await given()).length < before + expected; await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, JSON.stringify(await seen()));
    return (await given()).at(-1) as Seen;
  };
  const press = (on: Seen, title: string): Promise<Seen> => act({ message: on.id, choice: on.choices?.find((one) => one.title === title)?.id });

  for (const [lang, word] of [['en', 'A telephone'], ['ar', 'هاتف']]) assert.match((await at(`/phone/demo-shop?lang=${lang}`)).text, new RegExp(word as string));
  assert.match((await at('/')).text, /\/phone\/demo-shop/);
  assert.match((await act({ say: 'what are your opening hours' })).text, /automated assistant/);

  const link = await act({ say: 'where is my order DS-20417' });
  assert.ok(link.url, link.text);
  const { host, pathname, search, searchParams } = new URL(link.url);
  assert.equal(host, `demo-shop.localhost:${api.port}`, 'the link leads to this server');
  const browser = (path: string, call?: Call): Promise<Answer> => send(api, host, path, call);
  const first = await browser(`${pathname}${search}`);
  const form = new URLSearchParams({ code: searchParams.get('code') ?? '', issuer: /name="issuer" value="([^"]*)"/.exec(first.text)?.[1] ?? '' });
  const begun = await browser(pathname, { body: form.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `http://${host}` } });
  const customers = new URL(String(begun.headers.location));
  assert.match((await at(`${customers.pathname}${customers.search}`)).text, /made up and there is no password/);
  const chosen = await at('/customer', { body: new URLSearchParams([...customers.searchParams, ['who', 'cust-1']]).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const back = new URL(String(chosen.headers.location));
  const last = await browser(`${back.pathname}${back.search}`, { headers: { cookie: String(begun.headers['set-cookie']?.[0]).split(';', 1)[0] as string } });
  const digits = /class="digits"[^>]*>([\d ]+)</.exec(last.text)?.[1]?.replace(' ', '');
  assert.ok(digits, last.text);
  assert.match((await act({ say: digits })).text, /You are signed in here/);

  const question = await act({ say: 'cancel order DS-20417' });
  assert.deepEqual(question.choices?.map(({ title }) => title), ['Confirm', 'Cancel']);
  const done = await press(question, 'Confirm');
  assert.match(done.text, /cancelled/i);
  const count = (await given()).length;
  assert.deepEqual((await at('/phone/demo-shop', { body: { number: NUMBER, again: true } })).json, { status: 200 }, 'the same tap once more');
  await act({ say: 'what are your opening hours', fault: 'lose' });
  await act({ say: 'what are your opening hours', fault: 'busy' });
  const all = await given();
  assert.equal(all.length, count + 2, JSON.stringify(all.slice(count)));
  assert.equal(all.filter(({ text }) => /cancelled/i.test(text)).length, 1);

  // Off in the other tenants, as in every new one: the page says so with what is needed to turn it on, and no secret.
  assert.deepEqual((await at('/phone/demo-hotel', { body: { number: NUMBER, say: 'hello' } })).json, { status: 404 });
  const page = (await at('/phone/demo-hotel')).text;
  assert.match(page, /env:demo-hotel_ACCESS_TOKEN/);
  assert.match(page, /the channel is off for this tenant/);
  // Another page of the browser cannot write here, and nobody is let in to the provider without its token.
  assert.equal((await at('/phone/demo-shop', { method: 'POST', body: JSON.stringify({ number: NUMBER, say: 'x' }), headers: { 'content-type': 'text/plain' } })).status, 400);
  assert.equal((await at('/provider/v26.0/100000000000003/messages', { body: {} })).status, 401);
});
