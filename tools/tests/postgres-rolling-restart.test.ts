/**
 * Two nodes on one PostgreSQL, 200 customers in conversation at once, and one node at a time stopped
 * and started again. Every message gets its answer, every question that waited is still there, and
 * every confirmed cancellation reaches the shop's system exactly once. Run with `npm run test:postgres`.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { startServer } from '@ameen/server';
import { createDatabase, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { connectDemoTenant, createDemoSignIn, seedDemoTenant } from '../lib/demo.mjs';
import { Client, Node, freePort, orderOf, pause, startShop } from './rolling-nodes.js';
import { ROOT } from './server-helpers.js';

const SESSIONS = 200;
const TENANT = 'demo-shop';

await withPostgres('rolling restart: two nodes, 200 sessions', async () => {
  test(`a rolling restart under ${SESSIONS} concurrent sessions loses no turn and no pending confirmation`, { timeout: 15 * 60_000 }, async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'ameen-rolling-'));
    const [database, shop] = [await createDatabase('rolling', { pgvector: true, rowLevelSecurity: true }), await startShop()];
    const settings = join(folder, 'settings.json');
    writeFileSync(settings, JSON.stringify({ outbound: [{ origin: shop.url, tenants: [TENANT] }] }));
    const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);

    // The tenant is set up by a process that is gone before the first customer comes.
    const signIn = createDemoSignIn();
    const operator = () => startServer({
      config: { environment: 'test', role: 'edge', store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, trust: { signingKeyRef: 'env:SIGNING_KEY' }, packs: { directory: join(ROOT, 'packs') }, server: { port: 0, settingsPath: settings } },
      hooks: PACK_HOOKS, environment: { DATABASE_URL: database.service, SIGNING_KEY: signingKey }, log: () => undefined,
    });
    const first = await operator();
    const people = await seedDemoTenant(first.modules, { tenant: TENANT, pack: 'generic', signIn, changes: { mode: 'live' } });
    await connectDemoTenant(first.modules, { tenant: TENANT, pack: 'generic', location: shop.url, people });
    await first.stop();

    const environment = {
      ...process.env, APP_ENV: 'test', ROLE: 'all', STORE: 'postgres', STORE_URL_REF: 'env:DATABASE_URL', STORE_POOL_SIZE: '20', DATABASE_URL: database.service, SIGNING_KEY_REF: 'env:SIGNING_KEY', SIGNING_KEY: signingKey,
      PACKS_DIR: join(ROOT, 'packs'), SETTINGS_PATH: settings, MODEL_PROVIDER: 'mock', LOG_LEVEL: 'info', LIMIT_TENANT_REQUESTS_PER_MINUTE: '1000000', LIMIT_CUSTOMER_REQUESTS_PER_MINUTE: '10000', SHUTDOWN_GRACE_MS: '60000',
    };
    const nodes = [new Node(await freePort(), environment), new Node(await freePort(), environment)];
    t.after(async () => {
      for (const node of nodes) node.kill();
      shop.close();
      await database.drop();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    });
    await Promise.all(nodes.map((node) => node.start()));

    const ports = nodes.map(({ port }) => port);
    const clients = Array.from({ length: SESSIONS }, (_, at) => new Client({ at, ports, tenant: TENANT, token: signIn.token(TENANT, `cust-${at}`) }));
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
    const restarts = (async () => {
      for (const node of nodes) {
        await pause(1500);
        assert.equal(await node.stop(), 0, 'the process ended cleanly');
        await pause(500);
        await node.start();
      }
      restarting = false;
    })();
    await Promise.all([restarts, ...busy]);
    await Promise.all(clients.map((client, at) => (at % 2 === 1 ? client.confirm(questions[at] ?? '') : undefined)));
    t.diagnostic(`both nodes restarted and every question answered after ${Date.now() - started} ms`);

    // Sent against found: at the shop, in the answers, in the records of the turns, and in the ledger.
    assert.deepEqual([...shop.cancelled].sort(), clients.map(({ customer }): [string, number] => [orderOf(customer), 1]).sort(), 'each order cancelled exactly once');
    const sent = clients.flatMap(({ turns }) => [...turns]);
    assert.deepEqual(sent.filter(([, reply]) => reply === undefined), [], 'no message without an answer');
    assert.equal(new Set(sent.map(([, reply]) => reply.turnId)).size, sent.length, 'one turn per message');
    const last = await operator();
    try {
      const scope = tenantScope(TENANT);
      const { events } = last.modules.store.storage;
      let resumed = 0;
      for (const [key, reply] of sent) {
        const types = (await events.read(scope, `runtime.turn.${reply.turnId}`)).map(({ type }) => type);
        assert.equal(types.filter((type) => type === 'turn.completed').length, 1, `the turn of ${key} is on record as ended once: ${types.join(' ')}`);
        resumed += types.filter((type) => type === 'turn.resumed').length;
      }
      const receipts: string[] = [];
      let after = 0;
      for (;;) {
        const page = await last.modules.trust.ledger.read(scope, { afterSequence: after, limit: 1000 });
        receipts.push(...page.records.filter(({ kind, body }) => kind === 'receipt' && body['requestedActionId'] === 'orders.cancel_order').map(({ body }) => String(body['outcome'])));
        const end = page.records.at(-1)?.sequence;
        if (end === undefined) break;
        after = end;
      }
      assert.equal(receipts.filter((outcome) => outcome === 'executed').length, SESSIONS, 'one receipt per cancellation');
      const verified = await last.modules.trust.ledger.verify(scope);
      assert.equal(verified.ok, true, JSON.stringify(verified));
      t.diagnostic(`${sent.length} messages sent and answered, ${clients.reduce((sum, { retries }) => sum + retries, 0)} tries repeated, ${resumed} turns taken up again, ${after} ledger records verified`);
    } finally {
      await last.stop();
    }
    const written = nodes.flatMap(({ log }) => log.join('').split('\n')).filter((line) => /"level":"error"|server\.stop\.unfinished/.test(line));
    assert.deepEqual(written, [], 'no error in the log of a node');
  });
});
