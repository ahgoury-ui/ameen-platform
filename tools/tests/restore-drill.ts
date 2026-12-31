/**
 * The drill: two tenants are filled through the product, a copy is made with the program an operator
 * runs while customers go on talking, everything is destroyed, and a server on the restored copy
 * shows what was there. The same for SQLite and PostgreSQL.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { cryptoRegistry, platformScope, tenantScope, type JsonObject } from '@ameen/kernel';
import { startServer, type PlatformServer } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { plainRows, makePng } from '../../packages/knowledge/tests/make-pictures.js';
import { fakePictures } from '../../packages/server/tests/picture-kit.js';
import { CONSOLE_HOST } from '../lib/demo-staff.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { adminWorld, type AdminWorld } from './admin-helpers.js';
import { ROOT, key } from './server-helpers.js';

const [SHOP, BANK] = ['demo-shop', 'demo-bank'] as const;
const PICTURE = makePng({ width: 64, height: 64, rows: plainRows(64, 64, () => 255) }).toString('base64');
const QUESTIONS = { [SHOP]: 'Is the terrace heated in winter?', [BANK]: 'Where is the vault museum?' } as const;
const DOCUMENTS = { [SHOP]: 'The terrace is heated in winter.', [BANK]: 'The vault museum is in the cellar.' } as const;

/** A place for the data: how a server and the two programs find it, and how it is destroyed. */
export interface DrillPlace {
  readonly store: { readonly kind: 'sqlite'; readonly path: string } | { readonly kind: 'postgres'; readonly urlRef: string };
  /** What the server, the backup and the restore get to know. */
  readonly server: Record<string, string>;
  readonly backup: Record<string, string>;
  readonly restore: Record<string, string>;
  destroy(): Promise<void>;
  /** After everything has let go of it. */
  remove(): Promise<void>;
}

/** Runs a program of `tools/` as an operator does, on the sources. */
export function program(name: string, args: readonly string[], environment: Record<string, string>): Promise<{ readonly code: number | null; readonly output: string }> {
  const { STORE, STORE_PATH, STORE_URL_REF, SIGNING_KEY_REF, ...rest } = process.env;
  const child = spawn(process.execPath, ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(ROOT, 'tools', name), ...args], { cwd: ROOT, env: { ...rest, ...environment } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (output += part.toString()));
  return new Promise((resolve, reject) => void child.on('error', reject).on('close', (code) => resolve({ code, output })));
}

async function addDocument(world: AdminWorld, tenant: typeof SHOP | typeof BANK): Promise<void> {
  await world.ok(tenant, 'demo-business', '/knowledge/sources', { body: { source: 'house', title: 'House', name: 'house.html', content: `<h1>House</h1><p>${DOCUMENTS[tenant]}</p>` } });
  await world.twoPeople(tenant, 'demo-business', 'demo-risk', '/knowledge/sources/house/changes', {});
}

/** What a customer of the shop has afterwards: a conversation, and the receipt of an order that was cancelled. */
async function talk(world: AdminWorld): Promise<{ readonly token: string; readonly session: string; readonly receipt: string }> {
  const token = world.token(SHOP, 'cust-1');
  const session = await world.session(SHOP, token);
  const asked = await world.say(SHOP, session, 'cancel order DS-20417', { token });
  assert.equal(asked.json.status, 'needs_confirmation', asked.text);
  const done = await world.call(SHOP, '/v1/chat/confirm', { token, body: { sessionId: session, idempotencyKey: key(), accepted: true, token: asked.json.confirmation.token } });
  assert.equal(done.json.status, 'answered', done.text);
  return { token, session, receipt: String(done.json.receiptIds.at(-1)) };
}

/** A server on what was restored. Nothing is seeded: whatever it knows came out of the copy. */
async function reopen(world: AdminWorld, config: object, environment: Record<string, string>) {
  const server = await startServer({ config, environment, hooks: PACK_HOOKS, log: () => undefined, pictures: fakePictures({}), settings: { consoleHost: CONSOLE_HOST, platformIssuers: [world.staff.platformIssuer()] } });
  const ask = (tenant: string, path: string, more: Parameters<typeof send>[3] = {}): Promise<Answer> => send(server.address, `${tenant}.localhost`, path, more);
  return {
    server, ask,
    staff: (tenant: string, who: string, path: string, of = tenant) => ask(tenant, `/admin/api${path}`, { token: world.staff.token(of, who) }),
    say: async (tenant: string, sessionId: string, text: string, token?: string) => ask(tenant, '/v1/chat', { body: { sessionId, idempotencyKey: key(), input: { kind: 'text', text } }, ...(token === undefined ? {} : { token }) }),
  };
}

/** The ledger of a tenant, exported and given to the program that needs nothing of the platform. */
async function verifyOffline({ modules }: PlatformServer, directory: string, tenant: string): Promise<void> {
  const file = join(directory, `${tenant}.jsonl`);
  let text = '';
  for await (const line of modules.trust.ledger.export(tenant === 'platform' ? platformScope() : tenantScope(tenant))) text += `${line}\n`;
  writeFileSync(file, text);
  writeFileSync(join(directory, 'keys.json'), JSON.stringify(modules.signerKeys));
  const { code, output } = await program('verify-ledger.mjs', [file, '--keys', join(directory, 'keys.json'), '--ledger', tenant === 'platform' ? tenant : `tenant/${tenant}`], {});
  assert.deepEqual([code, /VERIFIED/.test(output)], [0, true], output);
}

export async function drill(t: TestContext, place: DrillPlace): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-drill-'));
  const signingKey = JSON.stringify([cryptoRegistry.exportPrivateKey(cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'shared' }).privateKey)]);
  const secrets = { SIGNING_KEY: signingKey, SIGNING_KEY_REF: 'env:SIGNING_KEY', BACKUP_KEY: Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url'), BACKUP_KEY_REF: 'env:BACKUP_KEY' };
  const environment = { ...secrets, ...place.server };
  // The customers here all have one address and ask as fast as they are answered: on a fast machine that is more than 60 times a minute.
  const config = { store: place.store, trust: { signingKeyRef: 'env:SIGNING_KEY' }, limits: { customerRequestsPerMinute: 10_000 } };
  const servers: PlatformServer[] = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await place.remove();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  const world = await adminWorld(t, { tenants: [SHOP, BANK], config, server: { environment, pictures: fakePictures({ 1: ['Engraving costs a little'] }) } });
  servers.push(world.server);
  await addDocument(world, SHOP);
  await addDocument(world, BANK);
  await world.ok(SHOP, 'demo-business', '/knowledge/sources', { body: { source: 'sign', title: 'Sign', name: 'sign.png', data: PICTURE } });
  // A picture is read by the worker, after the answer. Until then it is in the store, and there is no text of it to look at beside it.
  for (const deadline = Date.now() + 60_000; !(await world.ok(SHOP, 'demo-business', '/knowledge/sources/sign')).source.waits; await sleep(50)) assert.ok(Date.now() < deadline, 'the picture was never read');
  const { token, session, receipt } = await talk(world);
  const shown = await world.server.modules.trust.ledger.getReceipt(tenantScope(SHOP), receipt);
  assert.ok(shown);

  // Customers go on talking while the copy is made, and get their answers.
  let [answered, copying] = [0, true];
  const talking = (async () => {
    for (; copying; answered += 1) assert.equal((await world.say(BANK, await world.session(BANK), QUESTIONS[BANK])).status, 200);
  })();
  const taken = await program('backup.mjs', [directory], { ...secrets, ...place.backup });
  copying = false;
  await talking;
  assert.equal(taken.code, 0, taken.output);
  assert.ok(answered > 0, 'nobody was served meanwhile: this test shows nothing');
  const [backup = ''] = readdirSync(directory).filter((name) => name.endsWith('.backup'));

  // What comes after the copy is what a restore loses.
  await world.ok(SHOP, 'demo-business', '/knowledge/sources/house/withdraw', { body: { reason: 'after the copy' } });
  await world.server.stop();
  await place.destroy();

  const restored = await program('restore.mjs', [join(directory, backup)], { ...secrets, ...place.restore });
  assert.equal(restored.code, 0, restored.output);
  const again = await reopen(world, { environment: 'test', packs: { directory: join(ROOT, 'packs') }, server: { port: 0 }, ...config }, environment);
  servers.push(again.server);

  // The customer's conversation goes on, the receipt is the same one with a signature that holds, and the document answers.
  const known = await again.say(SHOP, session, QUESTIONS[SHOP], token);
  assert.equal(known.status, 200, known.text);
  assert.match(known.json.text, /The terrace is heated in winter/);
  assert.equal(known.json.citations[0].sourceId, 'house');
  const { trust } = again.server.modules;
  assert.deepEqual(await trust.ledger.getReceipt(tenantScope(SHOP), receipt), shown);
  const original = await again.staff(SHOP, 'demo-risk', '/knowledge/sources/sign/original');
  assert.deepEqual([original.status, original.json?.data], [200, PICTURE], original.text.slice(0, 200));

  // One tenant still sees nothing of the other's.
  assert.equal(await trust.ledger.getReceipt(tenantScope(BANK), receipt), undefined);
  const stranger = String((await again.ask(BANK, '/v1/disclosure', { body: {} })).json.sessionId);
  assert.doesNotMatch((await again.say(BANK, stranger, QUESTIONS[SHOP])).json.text, /heated/);
  assert.match((await again.say(BANK, stranger, QUESTIONS[BANK])).json.text, /in the cellar/);
  assert.equal((await again.say(BANK, session, 'hello', token)).status, 401, 'a customer of the shop is nobody at the bank');
  assert.equal((await again.staff(BANK, 'demo-risk', '/knowledge/sources', SHOP)).status, 401);
  const listed = (await again.staff(BANK, 'demo-risk', '/knowledge/sources')).json as { items: JsonObject[] };
  assert.ok(listed.items.length > 0 && !JSON.stringify(listed).includes('sign.png'));

  for (const ledger of [SHOP, BANK, 'platform']) await verifyOffline(again.server, directory, ledger);
  // A second restore does not go over what is in use.
  const second = await program('restore.mjs', [join(directory, backup)], { ...secrets, ...place.restore });
  assert.deepEqual([second.code, /empty place only/.test(second.output)], [1, true], second.output);
  assert.equal((await again.say(SHOP, session, 'hello', token)).status, 200);
}
