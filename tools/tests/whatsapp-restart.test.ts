/** Two servers on one store, and servers that are killed: a message by WhatsApp is still one turn and one answer. Decision 0124. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { send } from '../lib/http-client.mjs';
import { createWhatsAppSimulator } from '../lib/whatsapp-simulator.mjs';
import { adminWorld } from './admin-helpers.js';
import { Node, freePort, pause } from './rolling-nodes.js';
import { ROOT } from './server-helpers.js';
import { NUMBER_ID, REFS, SECRETS, SHOP, WEBHOOK } from './whatsapp-kit.js';

const HOST = '127.0.0.1';

/** The provider at a port of this machine, a store in a file, and as many servers as are asked for. */
async function place(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-whatsapp-'));
  const SIGNING_KEY = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const environment = { ...SECRETS, SIGNING_KEY };
  const nodes: Pick<Node, 'port' | 'stop' | 'kill'>[] = [];
  /** `slow`: how long the provider takes to say that it took a message. `taken`: told as soon as it has it. */
  const provider: { slow: number; taken?: () => void } = { slow: 0 };
  let turn = 0;
  /** As the provider does it: any server that takes it will do, and one that does not answer is tried again later. */
  const deliver = async (body: string, headers: Record<string, string>): Promise<{ readonly status: number }> => {
    for (const end = Date.now() + 60_000; Date.now() < end; await pause(100)) {
      const node = nodes[(turn += 1) % nodes.length] as Node;
      const answer = await send({ host: HOST, port: node.port }, `${SHOP}.localhost`, WEBHOOK, { body, headers, timeoutMs: 20_000 }).catch(() => undefined);
      if (answer?.status === 200) return answer;
    }
    throw new Error('no server took the notice');
  };
  const simulator = createWhatsAppSimulator({ appSecret: SECRETS['demo-shop_APP_SECRET'], accessToken: SECRETS['demo-shop_TOKEN'], numberId: NUMBER_ID, deliver, statuses: false });
  const site = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (part) => (body += part)).on('end', () => {
      const answer = simulator.answer({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body });
      if (answer === 'cut') return void request.socket.destroy();
      provider.taken?.();
      setTimeout(() => response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body), provider.slow);
    });
  });
  await new Promise<void>((resolve) => void site.listen(0, HOST, resolve));
  const origin = `http://${HOST}:${(site.address() as AddressInfo).port}`;
  const settings = { tenantSecretPrefixes: { env: '{tenant}_' }, whatsappApi: `${origin}/v26.0`, outbound: [{ origin }] };
  writeFileSync(join(directory, 'settings.json'), JSON.stringify(settings));
  const store = { kind: 'sqlite', path: join(directory, 'store.db') };
  const config = { environment: 'test', store, trust: { signingKeyRef: 'env:SIGNING_KEY' }, packs: { directory: join(ROOT, 'packs') } };
  const first = await adminWorld(t, { config, settings, server: { environment } });
  await first.server.modules.whatsapp.settings.set(tenantScope(SHOP), REFS, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: 0 });
  await first.server.stop();
  t.after(async () => {
    await Promise.all(nodes.map((node) => node.kill()));
    await new Promise((resolve) => site.close(resolve));
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return {
    simulator, nodes, provider,
    async another(): Promise<Node> {
      const node = new Node(await freePort(), { ...process.env, ...environment, APP_ENV: 'test', ROLE: 'all', STORE: 'sqlite', STORE_PATH: store.path, SETTINGS_PATH: join(directory, 'settings.json'), SIGNING_KEY_REF: 'env:SIGNING_KEY', PACKS_DIR: join(ROOT, 'packs'), MODEL_PROVIDER: 'mock', LIMIT_TURN_TIMEOUT_MS: '5000' });
      await node.start();
      nodes.push(node);
      return node;
    },
    /** One in this process whose clock is ahead of those that are gone, so that nobody waits for what they held. */
    async last(): Promise<{ turns(): Promise<number>; notSent(): Promise<readonly unknown[]> }> {
      const server = await startServer({ config: { ...config, server: { port: 0 } }, settings, environment, hooks: PACK_HOOKS, log: () => undefined, clock: { now: () => Date.now() + 10 * 60_000 } });
      const stop = async (): Promise<number> => (await server.stop(), 0);
      nodes.push({ port: server.address.port, stop, kill: stop as never });
      const recorded = async (type: string) => (await server.modules.trust.ledger.read(tenantScope(SHOP), { limit: 1000 })).records.filter(({ body }) => body['type'] === type);
      return {
        async turns() {
          assert.equal((await server.modules.trust.ledger.verify(tenantScope(SHOP))).ok, true);
          return (await recorded('runtime.turn.completed')).length;
        },
        notSent: async () => (await recorded('whatsapp.message.not_sent')).map(({ body }) => (body['data'] as { readonly reason: string }).reason),
      };
    },
  };
}
const met = async (what: string, is: () => boolean, within = 150_000): Promise<void> => {
  for (const end = Date.now() + within; !is(); await pause(50)) assert.ok(Date.now() < end, what);
};

test('two servers get the same notices at the same time: one answer each, in the order of the conversation', { timeout: 6 * 60_000 }, async (t) => {
  const { simulator, another, nodes, provider, last } = await place(t);
  // While one server waits for the provider, the other has the notice as well.
  provider.slow = 400;
  await Promise.all([another(), another()]);
  const phones = [1, 2, 3].map((n) => simulator.phone(`97150000000${n}`));
  for (let round = 1; round <= 3; round += 1) {
    const at = Date.now();
    // Two messages of one person at once, each brought three times: whichever server has the one must not touch the other.
    await Promise.all(phones.flatMap((phone) => ['a', 'b'].flatMap((which) => [1, 2, 3].map(() => phone.say('hello', { id: `wamid.${phone.number}.${round}${which}`, at })))));
    await met(`round ${round}`, () => phones.every(({ received }) => received.length >= 2 * round));
  }
  await pause(3000);
  assert.deepEqual(phones.map(({ received }) => received.length), [6, 6, 6]);
  await Promise.all(nodes.map((node) => node.stop()));
  const server = await last();
  assert.equal(await server.turns(), 18);
  assert.deepEqual(await server.notSent(), [], 'no server took what the other was sending for lost');
});

test('a server is killed right after it took a message, and while it answers: the next one ends it, and the answer comes once or is known not to be known', { timeout: 10 * 60_000 }, async (t) => {
  const { simulator, another, nodes, provider, last } = await place(t);
  const phone = simulator.phone('971500000001');
  let asked = 0;
  for (const wait of [0, 200, 600, 1000, 1400]) {
    const node = await another();
    asked += 1;
    await phone.say('hello', { id: `wamid.K${asked}` });
    await pause(wait);
    await node.kill();
    nodes.length = 0;
  }
  // And once in the moment in which the provider has the answer and did not say so yet.
  const sender = await another();
  provider.slow = 60_000;
  const taken = new Promise<void>((resolve) => (provider.taken = resolve));
  asked += 1;
  await phone.say('hello', { id: `wamid.K${asked}` });
  await taken;
  await sender.kill();
  nodes.length = 0;
  Object.assign(provider, { slow: 0, taken: undefined });
  const server = await last();
  asked += 1;
  await phone.say('hello', { id: 'wamid.LAST' });
  // Of the one that was killed while it sent, nobody can tell whether it arrived: all others do.
  await met('everything is answered', () => phone.received.some(({ ref }) => ref.includes(cryptoRegistry.hash('sha-256', 'wamid.LAST').value)));
  await pause(1000);
  t.diagnostic(`${phone.received.length} answers to ${asked} messages`);
  assert.ok(phone.received.length <= asked, 'none came twice');
  assert.equal(new Set(phone.received.map(({ ref }) => ref)).size, phone.received.length);
  assert.equal(await server.turns(), asked, 'one turn for each');
  const notKnown = (await server.notSent()).filter((reason) => reason === 'not_known').length;
  assert.ok(notKnown >= 1, 'of what was under way it is on record that nobody knows');
  assert.ok(asked - phone.received.length <= notKnown, 'what did not arrive is on record');
});
