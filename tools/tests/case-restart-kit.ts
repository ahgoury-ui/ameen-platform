/**
 * A request for a person outlives the processes that serve it. Real servers on one store are killed
 * where they stand: while the request waits, right after the person answered, and while a message of
 * the customer is on its way to the person. The next one goes on, nothing is lost or there twice,
 * and what the person who went away left behind waits again. Decision 0123.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { startServer, type PlatformServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { send } from '../lib/http-client.mjs';
import { QUEUES, adminWorld } from './admin-helpers.js';
import { Node, freePort, pause } from './rolling-nodes.js';
import { ROOT, key } from './server-helpers.js';

const SHOP = 'demo-shop';
const HOST = '127.0.0.1';
const MINUTE = 60_000;
/** For one answer: a turn writes dozens of times, and a busy disk can take most of a second for each. */
const PATIENCE = 90_000;
const ASKED = 'I want to speak to a person';
const FIRST = 'My red bicycle came without a bell';
const ANSWER = 'Good morning. I look into it.';
const LAST = 'It is about the order of last week';

export interface StoreOf {
  readonly config: JsonObject;
  /** The same store for a process of its own, and what both need to reach it. */
  readonly variables: Readonly<Record<string, string>>;
  /** Takes it away, when no server uses it any more. */
  remove(): Promise<void> | void;
}

interface Asked {
  readonly token: string;
  readonly body?: object;
}

/** The shop with a queue, and servers one after the other. `ahead` is how far the clock of the last one is in front. */
async function place(t: TestContext, { config, variables, remove }: StoreOf) {
  const SIGNING_KEY = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const environment = { ...variables, SIGNING_KEY };
  const whole = { environment: 'test', store: config, trust: { signingKeyRef: 'env:SIGNING_KEY' }, packs: { directory: join(ROOT, 'packs') } };
  const { server, staff, signIn, twoPeople } = await adminWorld(t, { config: whole, server: { environment } });
  await twoPeople(SHOP, 'demo-admin', 'demo-privacy', '/handoff/changes', { settings: QUEUES as unknown as JsonObject, version: 0 });
  await server.stop();
  const node = new Node(await freePort(), { ...process.env, ...environment, APP_ENV: 'test', ROLE: 'all', SIGNING_KEY_REF: 'env:SIGNING_KEY', PACKS_DIR: join(ROOT, 'packs'), MODEL_PROVIDER: 'mock' });
  let last: PlatformServer | undefined;
  t.after(async () => {
    await node.kill();
    await last?.stop();
    await remove();
  });
  let [port, ahead] = [node.port, 0];
  const claims = (): { readonly iat: number; readonly exp: number } => ({ iat: Math.floor((Date.now() + ahead) / 1000), exp: Math.floor((Date.now() + ahead) / 1000) + 600 });
  const ask = async (path: string, { token, body }: Asked): Promise<any> => {
    const answer = await send({ host: HOST, port }, `${SHOP}.localhost`, path, { token, timeoutMs: PATIENCE, ...(body === undefined ? {} : { body }) });
    assert.equal(answer.status, 200, `${path}: ${answer.text}`);
    return answer.json;
  };
  return {
    node,
    desk: (who: string, path: string, body?: object) => ask(`/admin/api${path}`, { token: staff.token(SHOP, who, claims()), ...(body === undefined ? {} : { body }) }),
    customer: (path: string, body: object) => ask(path, { token: signIn.token(SHOP, 'cust-1', claims()), body }),
    /** The last server, whose clock is ahead of those that are gone, so that nobody waits for what they held. */
    revive: async (): Promise<PlatformServer> => {
      ahead = 5 * MINUTE;
      last = await startServer({ config: { ...whole, server: { port: 0 } }, environment, hooks: PACK_HOOKS, log: () => undefined, clock: { now: () => Date.now() + ahead } });
      port = last.address.port;
      return last;
    },
    later: async (server: PlatformServer, by: number): Promise<void> => {
      ahead += by;
      await server.modules.mode.refresh();
    },
  };
}

const texts = (messages: readonly any[]): string[] => messages.filter(({ from }) => from === 'person').map(({ text }) => text as string);
const linesOf = ({ lines }: any, from: string): string[] => lines.filter((line: any) => line.from === from).map(({ text }: any) => text as string);

/** One request through three servers that are killed and one that ends it. */
export async function throughKills(t: TestContext, store: StoreOf): Promise<void> {
  const { node, desk, customer, revive, later } = await place(t, store);
  await node.start();
  const { sessionId } = await customer('/v1/disclosure', {});
  const say = (text: string, idempotencyKey = key()): Promise<any> => customer('/v1/chat', { sessionId, idempotencyKey, input: { kind: 'text', text } });
  const messages = (after?: string): Promise<any> => customer('/v1/chat/messages', { sessionId, ...(after === undefined ? {} : { after }) });
  assert.equal((await say(ASKED)).handoff.state, 'waiting');
  await say(FIRST);
  await node.kill();

  // While it waits: it is there once, and with all that was said.
  await node.start();
  const { items } = await desk('demo-desk', '/cases');
  assert.equal(items.length, 1);
  const at = `/cases/${items[0].id}`;
  await desk('demo-desk', `${at}/take`, {});
  assert.deepEqual(linesOf(await desk('demo-desk', at), 'customer'), [ASKED, FIRST]);
  const sent = key();
  assert.deepEqual(await desk('demo-desk', `${at}/message`, { text: ANSWER, key: sent }), { sent: true });
  await node.kill();

  // Right after the person answered: pressed again it is one message, and the customer has it once.
  await node.start();
  assert.deepEqual(await desk('demo-desk', `${at}/message`, { text: ANSWER, key: sent }), { sent: true });
  const first = await messages();
  assert.deepEqual([first.state, texts(first.messages)], ['taken', [ANSWER]]);
  const last = first.messages.at(-1).id;
  assert.deepEqual((await messages(last)).messages, []);
  const again = key();
  const lost = say(LAST, again).then(() => 'answered', () => 'cut off');
  await pause(150);
  await node.kill();
  t.diagnostic(`the message to the person was ${await lost}`);

  // A message on its way: whoever sends it again adds nothing, and the assistant stays silent.
  const server = await revive();
  const told = await say(LAST, again);
  assert.deepEqual([told.status, told.text, told.handoff.state], ['with_person', '', 'taken']);
  assert.deepEqual(linesOf(await desk('demo-desk', at), 'customer'), [ASKED, FIRST, LAST]);

  // The person does not come back: after the time that is set somebody else finds the request at its place.
  const look = () => server.modules.runtime.desk.get(tenantScope(SHOP), items[0].id, { principal: { id: 'nobody' } as never });
  for (const deadline = Date.now() + 5 * MINUTE; (await look()).state !== 'waiting'; await pause(200)) {
    assert.ok(Date.now() < deadline, 'it goes back');
    await later(server, 5 * MINUTE);
  }
  assert.equal((await desk('demo-desk-2', '/cases')).items[0].since, items[0].since);
  await desk('demo-desk-2', `${at}/take`, {});
  assert.deepEqual(linesOf(await desk('demo-desk-2', at), 'staff'), [ANSWER]);
  await desk('demo-desk-2', `${at}/end`, { as: 'to_assistant' });
  const end = await say('hello');
  assert.deepEqual([end.handoff.state, end.status], ['none', 'answered'], JSON.stringify(end));
  assert.deepEqual([(await desk('demo-desk', '/cases')).items, (await desk('demo-desk', '/cases?state=closed')).items.length], [[], 1]);
  assert.equal((await server.modules.trust.ledger.verify(tenantScope(SHOP))).ok, true);
}
