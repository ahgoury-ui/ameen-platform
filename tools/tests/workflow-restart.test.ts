/**
 * A workflow outlives the process that began it. A real server on SQLite is killed where it stands at
 * four places of one run: while staff are waited for, right after they decided, while the shop's system
 * works on the request, and when it has just answered. A new server goes on. The system was asked
 * once, the run ends, and the ledger is whole. The new server's clock is ahead, so nobody waits for a lease.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { startServer, type PlatformServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { send } from '../lib/http-client.mjs';
import { adminWorld } from './admin-helpers.js';
import { Node, freePort, pause } from './rolling-nodes.js';
import { ROOT, key } from './server-helpers.js';
import { PRAISE, adding } from './workflow-kit.js';

const SHOP = 'demo-shop';
const HOST = '127.0.0.1';
const WORDS = 'You are the best shop in town';
const RUNS = '/workflow-runs';
const MINUTE = 60_000;
/** For one answer: a turn writes dozens of times, and a busy disk can take most of a second for each. */
const PATIENCE = 90_000;
let copies = 0;

/** The system the words go to. It counts what it is asked for, says when it is, and answers only when it may. */
async function startSystem() {
  let asked: JsonObject[] = [];
  let arrived = (): void => undefined;
  let first: Promise<void> = Promise.resolve();
  let answers = true;
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (part: Buffer) => void (text += part.toString('utf8')));
    request.on('end', () => {
      asked.push(JSON.parse(text) as JsonObject);
      arrived();
      if (answers) response.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"received"}');
    });
  });
  await new Promise<void>((resolve) => void server.listen(0, HOST, resolve));
  /** For the next test. */
  const begin = (): void => {
    [asked, answers] = [[], true];
    first = new Promise((resolve) => void (arrived = resolve));
  };
  return { begin, url: `http://${HOST}:${(server.address() as AddressInfo).port}`, asked: () => asked, first: () => first, never: () => void (answers = false), close: () => (server.closeAllConnections(), server.close()) };
}

type Phase = 'waits for staff' | 'staff decided' | 'the system works' | 'the system answered';

/** The shop with its workflow and its system, on a store that is copied for each test. */
async function prepare() {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-workflow-'));
  mkdirSync(join(folder, 'store'));
  const system = await startSystem();
  const settings = { outbound: [{ origin: system.url, tenants: [SHOP] }] };
  writeFileSync(join(folder, 'settings.json'), JSON.stringify(settings));
  const SIGNING_KEY = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const configOf = (path: string) => ({ environment: 'test', store: { kind: 'sqlite', path }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, packs: { directory: join(ROOT, 'packs') } });
  const { server, staff, signIn, twoPeople } = await adminWorld({ after } as unknown as TestContext, { config: configOf(join(folder, 'store', 'store.db')), settings, server: { environment: { SIGNING_KEY } } });
  const change = (path: string, body: object): Promise<unknown> => twoPeople(SHOP, 'demo-engineer', 'demo-risk', path, body as JsonObject);
  await change('/connectors/changes', { connector: { id: 'words', kind: 'rest', displayName: 'Words', region: 'local', location: system.url, readOnly: false, enabled: true, settings: { operations: { give: { method: 'POST', path: '/words' } } } } });
  await change('/bindings/changes', { binding: { actionId: 'support.submit_feedback', version: '1', source: 'tenant', target: { kind: 'connector', ref: 'words', operation: 'give' }, argumentMapping: [{ to: '/body/comment', from: '/comment' }], resultMapping: [{ to: '/status', from: '/status' }], approval: { state: 'pending' }, secrets: {} } });
  await change('/overlays/changes', adding(PRAISE));
  await server.stop();
  return { folder, system, settings, SIGNING_KEY, configOf, tokens: { staff, signIn } };
}
let ready: Awaited<ReturnType<typeof prepare>>;
before(async () => void (ready = await prepare()), { timeout: 15 * MINUTE });
after(() => {
  ready.system.close();
  rmSync(ready.folder, { recursive: true, force: true, maxRetries: 5 });
});

async function place(t: TestContext) {
  const { folder, system, settings, SIGNING_KEY, configOf, tokens } = ready;
  system.begin();
  // The store, with the keys of the tenant beside it.
  const own = join(folder, `test-${(copies += 1)}`);
  cpSync(join(folder, 'store'), own, { recursive: true });
  const path = join(own, 'store.db');
  const node = new Node(await freePort(), { ...process.env, APP_ENV: 'test', ROLE: 'all', STORE: 'sqlite', STORE_PATH: path, SIGNING_KEY_REF: 'env:SIGNING_KEY', SIGNING_KEY, PACKS_DIR: join(ROOT, 'packs'), SETTINGS_PATH: join(folder, 'settings.json'), MODEL_PROVIDER: 'mock' });
  t.after(() => node.kill());

  let [port, ahead] = [node.port, 0];
  const seconds = (more: number): number => Math.floor((Date.now() + ahead) / 1000) + more;
  /** What a member of staff asks of the server that runs now. */
  const staff = async (who: string, path: string, body?: object): Promise<any> => {
    const answer = await send({ host: HOST, port }, `${SHOP}.localhost`, `/admin/api${path}`, { token: tokens.staff.token(SHOP, who, { iat: seconds(0), exp: seconds(600) }), timeoutMs: PATIENCE, ...(body === undefined ? {} : { body }) });
    assert.equal(answer.status, 200, `${who} ${path}: ${answer.text}`);
    return answer.json;
  };
  const customer = async (path: string, body: object): Promise<any> => {
    const answer = await send({ host: HOST, port }, `${SHOP}.localhost`, path, { token: tokens.signIn.token(SHOP, 'cust-1', { iat: seconds(0), exp: seconds(600) }), timeoutMs: PATIENCE, body });
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };
  /** Another server on the same store, whose clock is ahead of the one that is gone. */
  const revive = async () => {
    ahead = 10 * MINUTE;
    const server = await startServer({ config: { ...configOf(path), server: { port: 0 } }, settings, environment: { SIGNING_KEY }, hooks: PACK_HOOKS, log: () => undefined, clock: { now: () => Date.now() + ahead } });
    t.after(() => server.stop());
    port = server.address.port;
    return server;
  };
  return {
    system, node, staff, customer, revive,
    /** The new server's clock goes on. It reads the switch of the deployment again, which it does not trust for long. */
    later: async (server: PlatformServer) => {
      ahead += 5 * MINUTE;
      await server.modules.mode.refresh();
    },
  };
}

const decide = async (staff: Awaited<ReturnType<typeof place>>['staff'], id: string): Promise<void> => {
  const { run } = await staff('demo-operations', `${RUNS}/${id}`);
  if (run.waitsFor === 'approval') await staff('demo-operations', `${RUNS}/${id}/decision`, { accepted: true, digest: run.approval.digest });
};

for (const phase of ['waits for staff', 'staff decided', 'the system works', 'the system answered'] satisfies Phase[]) {
  test(`a server that is killed while ${phase}: another ends the run, and the system is asked once`, { timeout: 15 * MINUTE }, async (t) => {
    const { system, node, staff, customer, revive, later } = await place(t);
    if (phase === 'the system works') system.never();
    await node.start();
    const { sessionId } = await customer('/v1/disclosure', {});
    for (const text of ['praise for the shop', WORDS, 'yes']) await customer('/v1/chat', { sessionId, idempotencyKey: key(), input: { kind: 'text', text } });
    const { items: [{ id }] } = await staff('demo-operations', `${RUNS}?waitsFor=approval`);
    if (phase !== 'waits for staff') await decide(staff, id);
    if (phase === 'the system works' || phase === 'the system answered') {
      await staff('demo-operations', `${RUNS}/${id}/event`, { event: 'looked-into' });
      await system.first();
    }
    await node.kill();
    assert.equal(system.asked().length, phase.startsWith('the system') ? 1 : 0);

    const server = await revive();
    await decide(staff, id);
    if (!phase.startsWith('the system')) await staff('demo-operations', `${RUNS}/${id}/event`, { event: 'looked-into' });
    let settled = false;
    // Asked of the module and not of the admin API: there every look is on record, and writes to the disk.
    const look = () => server.modules.runtime.runs.get(tenantScope(SHOP), id);
    let run = await look();
    for (; run.waitsFor !== 'ended'; run = await look()) {
      // Whether the words arrived is known to the shop alone, and staff look there. Nothing is sent again before or after.
      if (run.waitsFor === 'outcome' && !settled) {
        for (const lost of (await staff('demo-operations', '/unfinished-actions')).items.filter(({ reason }: any) => reason !== 'receipt_outstanding')) {
          await staff('demo-operations', `/unfinished-actions/${lost.id}`, { carriedOut: true, note: 'The words are in the system of the shop.' });
          settled = true;
        }
      }
      await later(server);
      await pause(200);
    }
    assert.deepEqual([run.outcome?.end, system.asked().length, system.asked()[0]?.['comment']], ['completed', 1, WORDS], JSON.stringify(run));
    if (phase === 'the system works') assert.equal(settled, true, 'nobody could know it otherwise');
    if (!phase.startsWith('the system')) assert.equal(settled, false);
    const { trust } = server.modules;
    assert.equal((await trust.ledger.verify(tenantScope(SHOP))).ok, true);
    assert.match((await customer('/v1/chat', { sessionId, idempotencyKey: key(), input: { kind: 'text', text: 'hello' } })).text, /The shop has your words/);
  });
}
