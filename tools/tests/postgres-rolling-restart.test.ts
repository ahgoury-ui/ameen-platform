/**
 * Two nodes on one PostgreSQL, 200 customers in conversation at once, and one node at a time stopped
 * and started again. Every message gets its answer, every question that waited is still there, and
 * every confirmed cancellation reaches the shop's system exactly once. Then one node is killed in the
 * middle of turns, and the other ends them. Run with `npm run test:postgres`.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { startServer, type PlatformServer } from '@ameen/server';
import { createDatabase, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { connectDemoTenant, createDemoSignIn, seedDemoTenant } from '../lib/demo.mjs';
import { Client, Node, freePort, orderOf, pause, startShop, type Shop } from './rolling-nodes.js';
import { ROOT } from './server-helpers.js';

const SESSIONS = 200;
const TENANT = 'demo-shop';

/** A demo shop on a new database, connected to its own system, and two nodes that serve it. */
async function place(t: TestContext, name: string) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-rolling-'));
  const [database, shop] = [await createDatabase(name, { pgvector: true, rowLevelSecurity: true }), await startShop()];
  const settings = join(folder, 'settings.json');
  writeFileSync(settings, JSON.stringify({ outbound: [{ origin: shop.url, tenants: [TENANT] }] }));
  const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  // The tenant is set up, and looked at in the end, by a process no customer is served by.
  const operator = () => startServer({
    config: { environment: 'test', role: 'edge', store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, packs: { directory: join(ROOT, 'packs') }, server: { port: 0, settingsPath: settings } },
    hooks: PACK_HOOKS, environment: { DATABASE_URL: database.service, SIGNING_KEY: signingKey }, log: () => undefined,
  });
  const environment = {
    ...process.env, APP_ENV: 'test', ROLE: 'all', STORE: 'postgres', STORE_URL_REF: 'env:DATABASE_URL', STORE_POOL_SIZE: '20', DATABASE_URL: database.service, SIGNING_KEY_REF: 'env:SIGNING_KEY', SIGNING_KEY: signingKey,
    PACKS_DIR: join(ROOT, 'packs'), SETTINGS_PATH: settings, MODEL_PROVIDER: 'mock', LOG_LEVEL: 'info', LIMIT_TENANT_REQUESTS_PER_MINUTE: '1000000', LIMIT_CUSTOMER_REQUESTS_PER_MINUTE: '10000', SHUTDOWN_GRACE_MS: '60000',
  };
  const nodes = [new Node(await freePort(), environment), new Node(await freePort(), environment)] as const;
  t.after(async () => {
    shop.release();
    for (const node of nodes) await node.kill();
    shop.close();
    await database.drop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const signIn = createDemoSignIn();
  const first = await operator();
  const people = await seedDemoTenant(first.modules, { tenant: TENANT, pack: 'generic', signIn, changes: { mode: 'live' } });
  await connectDemoTenant(first.modules, { tenant: TENANT, pack: 'generic', location: shop.url, people });
  await first.stop();
  await Promise.all(nodes.map((node) => node.start()));
  const clientFor = (at: number, ports: readonly number[]): Client => new Client({ at, ports, tenant: TENANT, token: signIn.token(TENANT, `cust-${at}`) });
  const clientsOf = (count: number): Client[] => Array.from({ length: count }, (_, at) => clientFor(at, nodes.map(({ port }) => port)));
  return { shop, nodes, operator, clientFor, clientsOf };
}

interface Found {
  readonly sent: number;
  readonly resumed: number;
  readonly outcomes: readonly string[];
  readonly records: number;
}

/** What was sent against what is on record: every message has its answer and one turn, which ended once, and the ledger verifies. */
async function compare(server: PlatformServer, clients: readonly Client[]): Promise<Found> {
  const scope = tenantScope(TENANT);
  const { store, trust } = server.modules;
  const sent = clients.flatMap(({ turns }) => [...turns]);
  assert.deepEqual(sent.filter(([, reply]) => reply === undefined), [], 'no message without an answer');
  assert.equal(new Set(sent.map(([, reply]) => reply.turnId)).size, sent.length, 'one turn per message');
  let resumed = 0;
  for (const [key, reply] of sent) {
    const events = await store.storage.events.read(scope, `runtime.turn.${reply.turnId}`);
    const types = events.map(({ type }) => type);
    assert.equal(types.filter((type) => type === 'turn.completed').length, 1, `the turn of ${key} is on record as ended once: ${types.join(' ')}`);
    // A turn that ended keeps only its last event, so that is where it says how often it was taken up again.
    const { trace } = events.find(({ type }) => type === 'turn.completed')?.data as unknown as { trace: { resumed: number } };
    assert.equal(typeof trace.resumed, 'number');
    if (trace.resumed > 0) resumed += 1;
  }
  const outcomes: string[] = [];
  let records = 0;
  for (;;) {
    const page = await trust.ledger.read(scope, { afterSequence: records, limit: 1000 });
    outcomes.push(...page.records.filter(({ kind, body }) => kind === 'receipt' && body['requestedActionId'] === 'orders.cancel_order').map(({ body }) => String(body['outcome'])));
    const end = page.records.at(-1)?.sequence;
    if (end === undefined) break;
    records = end;
  }
  const verified = await trust.ledger.verify(scope);
  assert.equal(verified.ok, true, JSON.stringify(verified));
  return { sent: sent.length, resumed, outcomes, records };
}
/** Stops a node while a turn of this customer, who talks to that node only, waits for the shop; the shop answers when the node has begun to stop. */
async function stopInTheMiddle(shop: Shop, node: Node, client: Client): Promise<number | null> {
  await client.open();
  shop.hold(client.customer);
  const look = client.look();
  for (let n = 0; n < 600 && shop.held() === 0; n += 1) await pause(50);
  assert.equal(shop.held(), 1, 'a turn is in the middle of its work');
  const stops = node.underWayAtStops().length;
  const stopped = node.stop();
  for (let n = 0; n < 600 && node.underWayAtStops().length === stops; n += 1) await pause(50);
  shop.release();
  const [code] = await Promise.all([stopped, look]);
  return code;
}

const once = (clients: readonly Client[]): [string, number][] => clients.map(({ customer }): [string, number] => [orderOf(customer), 1]).sort();

await withPostgres('rolling restart: two nodes, 200 sessions, and a node that is killed', async () => {
  test(`a rolling restart under ${SESSIONS} concurrent sessions loses no turn and no pending confirmation`, { timeout: 15 * 60_000 }, async (t) => {
    const { shop, nodes, operator, clientFor, clientsOf } = await place(t, 'rolling');
    const clients = clientsOf(SESSIONS);
    const started = Date.now();
    const questions = await Promise.all(clients.map(async (client) => {
      await client.open();
      await client.look();
      return client.askToCancel();
    }));
    t.diagnostic(`${SESSIONS} questions wait after ${Date.now() - started} ms`);
    assert.equal(shop.cancelled.size, 0, 'nothing is cancelled before anybody said yes');

    // Every second customer goes on throughout and answers in between; the others answer when both nodes are new.
    let restarting = true;
    const busy = clients.map(async (client, at) => {
      if (at % 2 === 1) return;
      const answerAt = Date.now() + Math.random() * 8000;
      let answered = false;
      while (restarting || !answered) {
        if (!answered && Date.now() >= answerAt) {
          await client.confirm(questions[at] ?? '');
          answered = true;
        } else if (!answered) await pause(Math.random() * 500);
        else await client.look();
      }
    });
    const pinned = nodes.map((node, at) => clientFor(SESSIONS + at, [node.port]));
    const restarts = (async () => {
      for (const [at, node] of nodes.entries()) {
        await pause(1500);
        assert.equal(await stopInTheMiddle(shop, node, pinned[at] as Client), 0, 'the process ended cleanly');
        await pause(500);
        await node.start();
      }
      restarting = false;
    })();
    await Promise.all([restarts, ...busy]);
    const underWay = nodes.map((node) => node.underWayAtStops());
    t.diagnostic(`requests under way at the stops: ${JSON.stringify(underWay)}`);
    for (const stops of underWay) assert.ok(stops.length === 1 && (stops[0] ?? 0) > 0, 'each stop met work under way; without it this test shows nothing');
    await Promise.all(clients.map((client, at) => (at % 2 === 1 ? client.confirm(questions[at] ?? '') : undefined)));
    t.diagnostic(`both nodes restarted and every question answered after ${Date.now() - started} ms`);

    assert.deepEqual([...shop.cancelled].sort(), once(clients), 'each order cancelled exactly once');
    const last = await operator();
    const found = await compare(last, [...clients, ...pinned]).finally(() => last.stop());
    assert.equal(found.outcomes.filter((outcome) => outcome === 'executed').length, SESSIONS, 'one receipt per cancellation');
    t.diagnostic(`${found.sent} messages sent and answered, ${clients.reduce((sum, { retries }) => sum + retries, 0)} tries repeated, ${found.resumed} turns taken up again, ${found.records} ledger records verified`);
    const written = nodes.flatMap(({ log }) => log.join('').split('\n')).filter((line) => /"level":"error"|server\.stop\.unfinished/.test(line));
    assert.deepEqual(written, [], 'no error in the log of a node');
  });

  test('a node that is killed in the middle of turns: the other node takes them up, and nothing is done twice', { timeout: 10 * 60_000 }, async (t) => {
    const { shop, nodes, operator, clientsOf } = await place(t, 'killed');
    const clients = clientsOf(24);
    const [lookers, buyers] = [clients.slice(0, 12), clients.slice(12)];
    await Promise.all(clients.map((client) => client.open()));
    const questions = await Promise.all(buyers.map((client) => client.askToCancel()));
    // Every turn has asked the shop and waits for it; half of them on each node.
    shop.hold();
    const looks = lookers.map((client) => client.look());
    const answers = buyers.map((client, at) => client.answer(questions[at] ?? ''));
    for (let n = 0; n < 600 && shop.held() < clients.length; n += 1) await pause(50);
    assert.equal(shop.held(), clients.length, 'every turn is in the middle of its work');
    await nodes[0].kill();
    shop.release();
    const [, told] = await Promise.all([Promise.all(looks), Promise.all(answers)]);

    assert.deepEqual([...shop.cancelled].sort(), once(buyers), 'no cancellation reached the shop twice');
    const last = await operator();
    const found = await compare(last, clients).finally(() => last.stop());
    t.diagnostic(`${found.sent} messages, ${found.resumed} turns taken up from the killed node; the cancellations: ${JSON.stringify(found.outcomes)}`);
    assert.ok(found.resumed >= 6, `${found.resumed} turns were taken up`);
    // Whose node died after the shop was asked is told that the outcome is not known, never that nothing happened.
    for (const reply of told) assert.ok(/cancelled/.test(reply.text) || reply.error?.code === 'outcome_unknown', JSON.stringify(reply));
  });
});
