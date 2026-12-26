/**
 * The end-to-end script: starts the real server as a process of its own, offline, and goes through a
 * conversation of a customer with every demo tenant over HTTP, as the widget does, and through what
 * two members of staff do in the console, there also with the wizard that connects a system.
 * Usage: npm run e2e, or node tools/run-e2e.mjs where everything is built. Also run by the tests.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { repoRoot } from './lib/files.mjs';
import { visitConsole, visitWizard } from './lib/console-visit.mjs';
import { eventsOf, send } from './lib/http-client.mjs';

/** What each tenant's customer does: a look at something, and a change that is confirmed, repeated with the same key, and declined. */
const JOURNEYS = Object.freeze({
  'demo-bank': { look: 'show all my account balances', found: /18250\.4/, component: 'account_balance_summary', change: ['freeze my card', 'Demo Classic'], locale: 'en' },
  'demo-hotel': { look: 'what time is check-in', found: /15:00/, component: 'info_card', change: ['cancel my reservation please', 'DH-50721'], locale: 'en' },
  'demo-shop': { look: 'where is my order DS-20417?', found: /out for delivery/, component: 'info_card', change: ['cancel order DS-20417'], locale: 'en' },
  'demo-clinic': { look: 'what time do you open on friday', found: /14:00/, component: 'info_card', change: ['I want to make a complaint', 'nobody was at the desk'], locale: 'ar' },
});

const STARTED_WITHIN_MS = 90_000;
const STOPPED_WITHIN_MS = 30_000;

/**
 * The server with its demo tenants, on free ports.
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, api: { host: string, port: number }, site: number, exited: Promise<number | null> }>}
 */
async function startProcess() {
  /** @type {NodeJS.ProcessEnv} */
  const environment = { ...process.env, APP_ENV: 'development', ROLE: 'all', HOST: '127.0.0.1', PORT: '0', STORE: 'memory', MODEL_PROVIDER: 'mock', LOG_LEVEL: 'error', PACKS_DIR: join(repoRoot, 'packs'), WIDGET_DIR: join(repoRoot, 'apps/widget/dist'), CONSOLE_DIR: join(repoRoot, 'apps/console/dist') };
  for (const name of ['SETTINGS_PATH', 'SIGNING_KEY_REF', 'PACKS_TRUSTED_KEYS', 'MODEL_ROUTES']) delete environment[name];
  const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
  const child = spawn(process.execPath, [...flags, join(repoRoot, 'tools/serve.mjs'), '--demo', '--site-port', '0'], { cwd: repoRoot, env: environment, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const exited = new Promise((resolve) => void child.once('exit', resolve));
  const timer = setTimeout(() => child.kill('SIGKILL'), STARTED_WITHIN_MS);
  const started = await Promise.race([new Promise((resolve) => void child.once('message', resolve)), exited.then((code) => Promise.reject(new Error(`the server did not start: exit code ${code}`)))]);
  clearTimeout(timer);
  return { child, exited, .../** @type {{ api: { host: string, port: number }, site: number }} */ (started) };
}

/**
 * One customer's visit, from the page of the site to the end of the conversation.
 * @param {{ api: { host: string, port: number }, site: number }} server
 * @param {keyof typeof JOURNEYS} tenant
 */
async function visit({ api, site }, tenant) {
  const { look, found, component, change, locale } = JOURNEYS[tenant];
  const host = `${tenant}.localhost:${api.port}`;
  const origin = `http://localhost:${site}`;
  let count = 0;
  /** @param {string} path @param {import('./lib/http-client.mjs').Call} [call] */
  const ask = async (path, call = {}) => {
    const answer = await send(api, host, path, { ...call, headers: { origin } });
    assert.equal(answer.status, 200, `${tenant} ${path}: ${answer.status} ${answer.text}`);
    return answer;
  };
  // The site embeds the script, the script opens the frame, and only this site may hold it.
  const page = await send({ host: '127.0.0.1', port: site }, 'localhost', `/${tenant}`);
  assert.ok(page.text.includes(`<script src="http://${host}/widget.js" async></script>`));
  assert.match((await ask('/widget.js')).text, /ameenChat/);
  assert.match(String((await ask('/widget')).headers['content-security-policy']), new RegExp(`frame-ancestors 'self' ${origin}$`));
  for (const file of ['frame', 'chat', 'brand', 'cards', 'client', 'bridge', 'dom', 'style', 'texts']) await ask(`/widget/${file}.js`);

  const token = (await send({ host: '127.0.0.1', port: site }, 'localhost', `/token/${tenant}`, { method: 'POST' })).text;
  const opened = (await ask('/v1/disclosure', { token, body: { locale } })).json;
  assert.ok(opened.disclosure.text.length > 20 && opened.signedIn === true && opened.locale === locale, JSON.stringify(opened));
  const { sessionId } = opened;
  const next = () => `e2e-${tenant}-${(count += 1)}`;
  /** @param {string} text */
  const say = async (text) => (await ask('/v1/chat', { token, body: { sessionId, idempotencyKey: next(), locale, input: { kind: 'text', text } } })).json;

  const events = eventsOf((await ask('/v1/chat/stream', { token, body: { sessionId, idempotencyKey: next(), locale, input: { kind: 'text', text: look } } })).text);
  const looked = events.at(-1);
  assert.equal(looked?.event, 'done');
  assert.match(looked?.data.text, found);
  assert.equal(looked?.data.ui[0].component, component);

  /** Asks for the change and returns the button that says yes or no. @param {'confirm' | 'cancel'} kind */
  const askFor = async (kind) => {
    let reply;
    for (const text of change) reply = await say(text);
    assert.equal(reply.status, 'needs_confirmation', JSON.stringify(reply));
    const button = reply.ui.flatMap((/** @type {any} */ { actions = [] }) => actions).find((/** @type {any} */ action) => action.kind === kind);
    return { sessionId, idempotencyKey: next(), locale, question: button.value.question, accepted: kind === 'confirm' };
  };
  const declined = (await ask('/v1/chat/confirm', { token, body: await askFor('cancel') })).json;
  assert.deepEqual([declined.status, declined.error], ['answered', undefined], JSON.stringify(declined));
  const yes = await askFor('confirm');
  const done = (await ask('/v1/chat/confirm', { token, body: yes })).json;
  assert.ok(done.status === 'answered' && done.receiptIds.length > 0, JSON.stringify(done));
  assert.deepEqual((await ask('/v1/chat/confirm', { token, body: yes })).json, done, 'the same key again gives the same answer');
  // A stranger with the id of the session gets nothing of it.
  assert.equal((await send(api, host, '/v1/chat', { body: { sessionId, idempotencyKey: next(), input: { kind: 'text', text: look } } })).status, 404);
  return count;
}

/** Runs every journey. @returns {Promise<string[]>} what was done, one line per tenant */
export async function runEndToEnd() {
  const server = await startProcess();
  try {
    const tenants = /** @type {(keyof typeof JOURNEYS)[]} */ (Object.keys(JOURNEYS));
    const lines = await Promise.all(tenants.map(async (tenant) => `${tenant}: ${await visit(server, tenant)} messages, as expected`));
    lines.push(await visitConsole(server));
    lines.push(await visitWizard(server));
    server.child.send('shutdown');
    const timer = setTimeout(() => server.child.kill('SIGKILL'), STOPPED_WITHIN_MS);
    assert.equal(await server.exited, 0, 'the server stops cleanly');
    clearTimeout(timer);
    return lines;
  } finally {
    if (server.child.exitCode === null) server.child.kill('SIGKILL');
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    for (const line of await runEndToEnd()) console.log(`e2e: ${line}`);
  } catch (error) {
    console.error(`e2e: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
