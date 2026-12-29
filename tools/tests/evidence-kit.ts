/** A demo tenant whose clock can be moved on, and something that happened in it, for the tests of evidence. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { adminWorld, watched, type AdminWorld, type Before } from './admin-helpers.js';

export const BANK = 'demo-bank';
export const DAY = 86_400_000;
export const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
export const LONG = { timeout: 5 * 60_000 };

export interface Audited extends AdminWorld {
  wait(ms: number): void;
  before(run: Before | undefined): void;
  now(): number;
  pack(who: string, body?: JsonObject): ReturnType<AdminWorld['ask']>;
}

export async function audited(t: TestContext, tenants: Parameters<typeof adminWorld>[1] & object = {}): Promise<Audited> {
  let ahead = 0;
  let run: Before | undefined;
  const now = (): number => Date.now() + ahead;
  const claims = () => ({ iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 600 });
  const world = await adminWorld(t, { tenants: [BANK, 'demo-shop'], claims, ...tenants, server: { clock: { now }, wrapStore: watched((call, args) => run?.(call, args)) } });
  return { ...world, now, wait: (ms) => void (ahead += ms), before: (next) => void (run = next), pack: (who, body = {}) => world.ask(BANK, who, '/evidence/packs', { body: { framework: 'cbuae', from: day(now()), to: day(now()), ...body } }) };
}

/** A customer who asks, agrees and wants to know what is held; and staff who change something with a second person. */
export async function aDay(world: Audited, customer: string): Promise<void> {
  const token = world.token(BANK, customer);
  assert.equal((await world.say(BANK, await world.session(BANK, token), 'show my cards', { token })).status, 200);
  const { request } = await world.ok(BANK, 'demo-privacy', '/data-requests', { body: { subjectId: customer, type: 'access', channel: 'web' } });
  await world.ok(BANK, 'demo-privacy', `/data-requests/${request.id}/note`, { body: { text: 'called back at +971 50 123 4567' } });
  await world.ok(BANK, 'demo-privacy', `/data-requests/${request.id}/fulfil`, { body: {} });
}

export async function changed(world: Audited): Promise<string> {
  const { version } = (await world.ok(BANK, 'demo-privacy', '/consent/versions', { body: { purpose: 'support', version: `v${world.now()}`, texts: { en: 'May we keep this?', ar: 'هل يجوز لنا حفظ هذا؟' } } })) as { version: { version: string } };
  return (await world.twoPeople(BANK, 'demo-privacy', 'demo-risk', '/consent/changes', { purpose: 'support', version: version.version, reason: 'asked for by sara@example.com' })).id as string;
}
