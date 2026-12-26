/** What is left behind by the wizard, what a tenant's words take from its pack, and what becomes of its own actions later on. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformScope, tenantIdOf, tenantScope, withTenant, type JsonObject } from '@ameen/kernel';
import { connectSystem, contentOf, journeys, prepareSystem, talkAsCustomer } from '../lib/connect-journey.mjs';
import { PLATFORM } from './admin-helpers.js';
import { QUIET } from './admin-tenant.js';
import { ROOT } from './server-helpers.js';
import { NEW, connectWorld, type ConnectWorld } from './connect-world.js';

const PLANS = 'connect.plans';
const plansOf = async ({ server }: ConnectWorld): Promise<number> => (await server.modules.store.storage.documents.query(tenantScope(NEW), PLANS, { limit: 50 })).items.length;

test('what was kept for a request goes when it is refused, carried out or run out, and not before', async (t) => {
  let ahead = 0;
  const world = await connectWorld(t, { server: { clock: { now: () => Date.now() + ahead } } });
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const { at, version } = await prepareSystem(admin, journeys(world.systems).openapi, 'generic');
  const ask = async (): Promise<string> => (await admin(`${at}/changes`, { version, reason: 'for the test' })).change.id;
  const tidy = async (): Promise<number> => {
    const tenant = (await world.server.modules.store.platform.tenants.get(platformScope(), tenantIdOf(tenantScope(NEW))))?.tenant ?? assert.fail('no tenant');
    return withTenant(tenant, () => world.server.modules.controlPlane.tidyTenant(tenantScope(NEW)));
  };
  // Two requests for the same: one refused leaves the other what it needs.
  const [first, other] = [await ask(), await ask()];
  assert.equal(await plansOf(world), 1);
  await second(`/changes/${first}/decision`, { approve: false });
  assert.deepEqual([await plansOf(world), (await second(`/changes/${other}`)).content.parts[0].part], [1, 'summary']);
  await second(`/changes/${other}/decision`, { approve: false });
  assert.equal(await plansOf(world), 0);
  assert.equal((await second(`/changes/${other}`)).content, undefined, 'the change is still on record, without a content');
  // Run out: nobody does anything, and the caretaker's round removes it.
  await ask();
  assert.deepEqual([await tidy(), await plansOf(world)], [0, 1], 'not while somebody waits');
  ahead += 400 * 24 * 60 * 60_000;
  // The server's own round may have been there first.
  await tidy();
  assert.equal(await plansOf(world), 0);
});

test('what was kept goes when the request is carried out, and a tenant\'s own actions live through another version of the pack, an export, an erasure and a restore', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-packs-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(join(ROOT, 'packs', 'generic'), join(directory, 'packs', 'generic'), { recursive: true });
  cpSync(join(ROOT, 'packs', 'generic'), join(directory, 'packs', 'generic@1.1.0'), { recursive: true });
  const manifest = join(directory, 'packs', 'generic@1.1.0', 'pack.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '1.1.0' }));
  execFileSync(process.execPath, [join(ROOT, 'tools', 'sign-packs.mjs'), '--root', directory]);

  let ahead = 0;
  const claims = (): JsonObject => ({ iat: Math.floor((Date.now() + ahead) / 1000), exp: Math.floor((Date.now() + ahead) / 1000) + 600 });
  const world = await connectWorld(t, { config: { packs: { directory: join(directory, 'packs') } }, claims, server: { clock: { now: () => Date.now() + ahead } } });
  const [admin, second, owner] = [world.person('demo-admin'), world.person('demo-admin-2'), world.person('demo-owner', PLATFORM)];
  const journey = journeys(world.systems).openapi;
  const at = `/platform/tenants/${NEW}`;
  const setTenant = async (change: JsonObject): Promise<any> => {
    const { tenant: { id: _id, createdAt: _made, updatedAt: _changed, ...record }, version } = await owner(at);
    return owner(at, { tenant: { ...record, ...change }, version }, 'PUT');
  };
  const own = async (): Promise<string[]> => (await admin('/actions')).items.map(({ id }: any) => id as string).filter((id: string) => id.startsWith('custom.'));
  await setTenant({ packIds: ['generic@1.0.0'] });
  await connectSystem({ admin, second }, journey, 'generic');
  assert.equal(await plansOf(world), 0, 'nobody waits for it any more');
  await talkAsCustomer(world.customer('cust-1'), journey, 'on-1-0');

  await setTenant({ packIds: ['generic@1.1.0'] });
  const { items: [pack] } = await admin('/packs');
  assert.deepEqual([pack.version, pack.versions.map(({ fits }: any) => fits), await own()], ['1.1.0', [true, true], ['custom.list_deliveries', 'custom.move_delivery']]);
  await talkAsCustomer(world.customer('cust-2'), journey, 'on-1-1');

  // A draft that waits for a second person goes with the tenant; what is in force is in the bundle.
  const waiting = await prepareSystem(admin, journeys(world.systems).tools, 'generic');
  await admin(`${waiting.at}/changes`, { version: waiting.version, reason: 'open when the tenant goes' });
  assert.equal(await plansOf(world), 1);
  const { bundle } = await owner(`${at}/export`, {});
  const { version } = await setTenant({ status: 'suspended' });
  ahead += QUIET;
  await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/erase`, { version });
  assert.equal(await plansOf(world), 0);
  await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `${at}/restore`, { bundle });
  if ((await owner(at)).tenant.status !== 'active') await setTenant({ status: 'active' });
  assert.deepEqual([await own(), (await admin('/connectors')).items.length, (await admin('/bindings')).items.length, await plansOf(world)], [['custom.list_deliveries', 'custom.move_delivery'], 1, 2, 0]);
  await world.server.modules.mode.refresh();
  await talkAsCustomer(world.customer('cust-3'), journey, 'restored');
  assert.deepEqual(world.arrivals().map(({ customer }) => customer), ['cust-1', 'cust-2', 'cust-3']);
});

test('a word that takes requests from the pack is refused when it is common, and otherwise named to both people', async (t) => {
  const world = await connectWorld(t);
  const [admin, second] = [world.person('demo-admin'), world.person('demo-admin-2')];
  const { at, draft, version } = await prepareSystem(admin, journeys(world.systems).openapi, 'generic');
  const saying = (phrases: string[]): JsonObject => {
    const content = structuredClone(contentOf(draft));
    content.choices.listDeliveries.phrases = phrases;
    return content;
  };
  let kept = await admin(at, { version, content: saying(['account', 'invoice', 'the']) }, 'PUT');
  assert.deepEqual(kept.problems.filter(({ code }: any) => code === 'phrase_common').map(({ field }: any) => field), ['account', 'invoice', 'the']);
  // What a rule of the pack answers stays with the pack: the phrase would never be asked.
  kept = await admin(at, { version: kept.version, content: saying(['invoice for my order', 'my deliveries']) }, 'PUT');
  assert.deepEqual(kept.problems, [{ code: 'phrase_answered', operation: 'listDeliveries', field: 'invoice for my order (orders.get_invoice)' }]);
  // The pack takes a delivery for something about orders and would ask which: that it goes elsewhere is named.
  assert.deepEqual(kept.summary.moves.map(({ text, from, to }: any) => [text, from, to]), [['my deliveries', 'orders', 'custom.list_deliveries'], ['move delivery', 'orders', 'custom.move_delivery'], ['move my delivery', 'orders', 'custom.move_delivery']]);
  // Words that only the pack's patterns take, in more than one word: that may be meant, so it is named.
  kept = await admin(at, { version: kept.version, content: saying(['my points', 'my deliveries']) }, 'PUT');
  assert.deepEqual(kept.problems, []);
  const taken = kept.summary.moves;
  assert.ok(taken.some(({ text, to }: any) => text === 'my points' && to === 'custom.list_deliveries') && taken.every(({ from, to, text }: any) => from !== to && /^custom\.(list_deliveries|move_delivery)$/.test(to) && typeof text === 'string'), JSON.stringify(taken));
  const { change } = await admin(`${at}/changes`, { version: kept.version, reason: 'it is meant' });
  assert.deepEqual((await second(`/changes/${change.id}`)).content.parts[0].wanted.moves, taken);
  await second(`/changes/${change.id}/decision`, { approve: true });
  await admin(`/changes/${change.id}/apply`, {});
  assert.deepEqual((await admin(at)).summary.moves, [], 'nothing more moves: it is so now');

  // The same for whoever writes the overlay itself.
  const { items: [{ overlay }] } = await admin('/packs');
  const own = (overlay.overlay ?? overlay) as any;
  const wider = { ...own, routing: [...own.routing, { ...own.routing[0], id: 'by-hand', all: ['\\baccount\\b'] }] };
  const asked = await admin('/overlays/changes', { overlay: wider, reason: 'by hand' });
  assert.ok(asked.moves.some(({ rule, to }: any) => rule === 'by-hand' && to === 'custom.list_deliveries'), JSON.stringify(asked.moves));
  assert.deepEqual((await second(`/changes/${asked.change.id}`)).content.moves, asked.moves);
});

test('an operation and a field with a name that every object has go through the whole wizard', async (t) => {
  const world = await connectWorld(t);
  const admin = world.person('demo-admin');
  const text = { type: 'string' };
  const operation = (operationId: string, field: string): object => ({ get: { operationId, parameters: [{ name: 'customerId', in: 'path', required: true, schema: text }, { name: field, in: 'query', schema: text }], responses: { 200: { description: 'x', content: { 'application/json': { schema: { type: 'object', properties: { status: text, [field]: text } } } } } } } });
  const names = ['constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf'];
  const document = JSON.stringify({ openapi: '3.0.3', info: { title: 'x', version: '1' }, paths: { ...Object.fromEntries(names.map((name, index) => [`/customers/{customerId}/t${index}`, operation(name, name)])), '/customers/{customerId}/t9': JSON.parse(JSON.stringify(operation('PROTO', 'PROTO')).replaceAll('PROTO', '__proto__')), '/customers/{customerId}/{constructor}': operation('last', 'page') } });
  const { draft: { id }, version } = await admin('/connect/drafts', { title: 'Names', pack: 'generic' });
  let kept = await admin(`/connect/drafts/${id}/source`, { version, document });
  assert.deepEqual([kept.draft.source.operations.length, kept.draft.source.skipped], [7, []]);
  const content = structuredClone(contentOf(kept.draft)) as any;
  content.connection = { id: 'names', kind: 'rest', displayName: 'Names', region: 'local', location: `${world.systems}/deliveries` };
  Object.values(content.choices).forEach((choice: any, index) => Object.assign(choice, { use: true, reviewed: true, phrases: [`give me thing ${'abcdefg'[index]}`] }));
  kept = await admin(`/connect/drafts/${id}`, { version: kept.version, content }, 'PUT');
  assert.deepEqual(kept.problems, []);
  const typed = structuredClone(content);
  typed.choices.last.inputs['/path/constructor_1'].name = 'constructor';
  kept = await admin(`/connect/drafts/${id}`, { version: kept.version, content: typed }, 'PUT');
  assert.ok(kept.problems.some(({ code }: any) => code === 'slot_name'), 'a name typed by hand is told apart by its own problem');
  kept = await admin(`/connect/drafts/${id}`, { version: kept.version, content }, 'PUT');
  for (const { name } of kept.draft.source.operations) {
    const args = name === 'last' ? { [kept.draft.choices.last.inputs['/path/constructor_1'].name]: 'v' } : {};
    assert.equal((await admin(`/connect/drafts/${id}/preview`, { operation: name, arguments: args })).from, 'sample', name);
  }
  assert.equal((await admin(`/connect/drafts/${id}/changes`, { version: kept.version, reason: 'all of them' })).change.status, 'pending');
  await assert.rejects(admin(`/connect/drafts/${id}/preview`, { operation: 'isPrototypeOf', arguments: {} }), /no such operation/);
});
