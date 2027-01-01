/** Plans with made-up names and amounts, and the ways of the tests to give one, to go to another month and to check an exported ledger. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { platformScope, tenantScope, type JsonObject, type PublicKeyRecord } from '@ameen/kernel';
import { verifyUsage, type Checked } from '../verify-usage.mjs';
import { createCallSimulator, type CallSimulator } from '../lib/call-simulator.mjs';
import { send } from '../lib/http-client.mjs';
import { reservedScope } from '../../packages/server/src/platform-log.js';
import { PLATFORM, type AdminWorld } from './admin-helpers.js';
import { NUMBER, SECRET, SETTINGS } from './call-kit.js';
import { inTenant } from './voice-kit.js';
import { lines, type Lines, type LinesOptions } from './whatsapp-kit.js';

export const SHOP = 'demo-shop';
export const PLAN: JsonObject = {
  id: 'harbour', title: { en: 'Harbour', ar: 'المرفأ' }, edition: 'cloud', currency: 'XTS', fee: '100', features: ['voice', 'whatsapp', 'calls'],
  measures: { conversations: { included: 1, above: { price: '0.25' } }, turns: { included: 2, above: { price: '0.1' } }, actions: { included: 0, above: { price: '1.5' } }, voiceMinutes: { included: 0, above: { price: '0.05' } }, callMinutes: { included: 0, above: { price: '0.02' } }, 'messages.whatsapp': { included: 1, above: { price: '0.01' } } },
};
export const planWith = (id: string, more: JsonObject): JsonObject => ({ ...PLAN, id, ...more });

type Asking = Pick<AdminWorld, 'twoPeople' | 'ok'>;
/** A plan of the catalogue, and the tenant that has it from a month on: each decided by two people of the operator. */
export async function addPlan(world: Asking, plan: JsonObject): Promise<number> {
  await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', '/platform/plans', { plan });
  return (await world.ok(PLATFORM, 'demo-owner', '/platform/plans')).items.find((one: { id: string }) => one.id === plan['id']).version as number;
}
export async function givePlan(world: Asking, plan: JsonObject, from: string, { tenant = SHOP, ...more }: { readonly tenant?: string; readonly account?: string } = {}): Promise<void> {
  const version = await addPlan(world, plan);
  await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/tenants/${tenant}/plan`, { plan: plan['id'] as string, version, from, ...more });
}
export const monthOf = (time: number): string => new Date(time).toISOString().slice(0, 7);
/** Time goes by as it does where servers run: their rounds have kept it up to an hour ago. */
export async function passes(world: Lines, ms: number): Promise<void> {
  await world.later(ms);
  const { documents } = world.server.modules.store.storage;
  const home = reservedScope(platformScope());
  const found = await documents.get<JsonObject>(home, 'control.metering', 'time');
  if (found) await documents.put(home, 'control.metering', 'time', { ...found.value, time: new Date(world.now() - 3_600_000).toISOString() }, { ifVersion: found.version });
}
/** From a time to an hour of a day of the next month. */
export function toNextMonth(now: number, day = 1, hour = 2): number {
  const at = new Date(now);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, day, hour) - now;
}

/** The ledger of a tenant as it is exported, held against itself by the tool that anybody can run. */
export async function checked(world: AdminWorld, tenant = SHOP, change: (line: string) => string = (line) => line): Promise<Checked> {
  const { trust, signerKeys } = world.server.modules;
  const lines: string[] = [];
  await inTenant(world, async () => {
    for await (const line of trust.ledger.export(tenantScope(tenant))) lines.push(change(line));
  }, tenant);
  return verifyUsage(lines, { trustedKeys: signerKeys as readonly PublicKeyRecord[], expectLedger: `tenant/${tenant}` });
}
/** What the platform's own ledger holds of a type. */
export async function onPlatform(world: AdminWorld, type: string): Promise<JsonObject[]> {
  const { records } = await world.server.modules.trust.ledger.read(platformScope(), { limit: 1000 });
  return records.filter(({ body }) => body['type'] === type).map(({ body }) => body['data'] as JsonObject);
}
export const noTrouble = (world: AdminWorld): void => assert.deepEqual(world.log.filter(({ event }) => event.startsWith('usage.')), []);
/** A server whose clock stands early in the month after this one, so that no test runs into the end of a month. */
export async function early(t: TestContext, options: LinesOptions = {}): Promise<Lines> {
  const world = await lines(t, options);
  await passes(world, toNextMonth(world.now(), 10));
  await world.server.caretaker.round();
  return world;
}
/** A telephone that calls the shop of a server that began with `CALL_SECRETS`. */
export const CALL_SECRETS = { 'demo-shop_SIGNS': SECRET };
export async function telephone(world: Lines): Promise<CallSimulator> {
  await inTenant(world, () => world.server.modules.calls.settings.set(tenantScope(SHOP), SETTINGS, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces: 0 }));
  return createCallSimulator({ secret: SECRET, number: NUMBER, now: world.now, ask: (path, body, headers) => send(world.server.address, `${SHOP}.localhost`, path, { body, headers }) });
}
/** The token of a customer at the time of the server. */
export const tokenOf = (world: Lines, who = 'cust-1', tenant = SHOP): string => world.signIn.token(tenant, who, { iat: Math.floor(world.now() / 1000), exp: Math.floor(world.now() / 1000) + 3600 });
