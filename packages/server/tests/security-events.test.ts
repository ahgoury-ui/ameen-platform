/** What a security event says, and what it never says; and how the rounds of a worker serve many tenants. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { platformScope, tenantScope, type JsonObject } from '@ameen/kernel';
import { OCSF_VERSION, SECURITY_EVENTS } from '../src/security-export/events.js';
import { createExporter } from '../src/security-export/index.js';
import { HOTEL, SHOP, START, bench, by, settingsOf } from './security-export-kit.js';

const HERE = dirname(fileURLToPath(import.meta.url));
interface Shape { readonly uid?: number; readonly constraints?: { readonly at_least_one?: readonly string[] }; readonly attributes: Readonly<Record<string, { readonly type: string; readonly required?: true; readonly array?: true; readonly values?: readonly (number | string)[] }>> }
/** Cut from the published schema: of each class and object what is required and what is written here. */
const OCSF = JSON.parse(readFileSync(join(HERE, 'ocsf-1.10.0.json'), 'utf8')) as { readonly classes: Record<string, Shape>; readonly objects: Record<string, Shape> };

/** What of a value is not as the schema has it. */
function faults(value: any, shape: Shape, at: string): string[] {
  const found = Object.entries(shape.attributes).filter(([name, { required }]) => required && value[name] === undefined).map(([name]) => `${at}.${name} is missing`);
  if (shape.constraints?.at_least_one && !shape.constraints.at_least_one.some((name) => value[name] !== undefined)) found.push(`${at} has none of ${shape.constraints.at_least_one.join()}`);
  for (const [name, given] of Object.entries(value as Record<string, any>)) {
    const rule = shape.attributes[name];
    if (!rule) found.push(`${at}.${name} is not in the schema`);
    else for (const one of rule.array ? (given as any[]) : [given]) {
      if (rule.type.startsWith('object:')) found.push(...faults(one, OCSF.objects[rule.type.slice(7)] as Shape, `${at}.${name}`));
      else if (/^(integer|long|timestamp)_t$/.test(rule.type) ? !Number.isSafeInteger(one) : rule.type === 'boolean_t' ? typeof one !== 'boolean' : typeof one !== 'string') found.push(`${at}.${name} is no ${rule.type}`);
      if (rule.values && !rule.values.includes(one)) found.push(`${at}.${name} is ${String(one)}`);
    }
  }
  return found;
}

const PERSON = { kind: 'staff', id: 'mona.salem@demo-shop.example' } as const;
const PRIVATE = { reason: 'Mona Salem lost her phone, call +971501234567', note: 'IBAN AE070331234567890123456', by: 'mona.salem@demo-shop.example', permission: 'keys.manage' };

test('every kind of event is one of the published schema, and says nothing about a person', async () => {
  const b = bench();
  const node = b.node('a');
  await node.set(SHOP, settingsOf('demo-shop'), { ...by, replaces: 0 });
  const types = Object.keys(SECURITY_EVENTS).filter((type) => type !== 'recovery');
  for (const type of types) await b.add(SHOP, type, { ...PRIVATE, ...Object.fromEntries(['reason', 'kind', 'category', 'what', 'limit', 'mode', 'to'].map((name) => [name, PRIVATE.reason])) }, { actor: PERSON, subject: 'staff:mona.salem@demo-shop.example' });
  await b.add(SHOP, 'identity.api_key.issued_failed', PRIVATE, { actor: { kind: 'customer', id: '784-1990-1234567-1' }, subject: 'key:+971501234567' });
  assert.equal(await node.delivery.deliver(SHOP), 'done');
  const events = b.got.flatMap(({ events: some }) => some);
  assert.equal(events.length, types.length + 2);
  const classes = new Map(Object.values(OCSF.classes).map((shape) => [shape.uid, shape]));
  for (const event of events) {
    assert.deepEqual(faults(event, classes.get(event.class_uid) as Shape, event.metadata.event_code), []);
    assert.equal(event.type_uid, event.class_uid * 100 + event.activity_id);
    assert.equal(event.metadata.version, OCSF_VERSION);
    const text = JSON.stringify(event);
    for (const secret of [/mona/i, /salem/i, /5012345/, /AE0703/, /784-/, /shop-secret/, /@/]) assert.doesNotMatch(text, secret, event.metadata.event_code);
  }
  const last = events.at(-1);
  assert.deepEqual([last.status_id, last.metadata.event_code], [2, 'identity.api_key.issued_failed'], 'what was recorded and could not be done says so');
});

test('the same person has the same code in one tenant and another one elsewhere, and a taken-out card number is no attack', async () => {
  const b = bench();
  const node = b.node('a');
  for (const [scope, tenant] of [[SHOP, 'demo-shop'], [HOTEL, 'demo-hotel']] as const) {
    await node.set(scope, settingsOf(tenant), { ...by, replaces: 0 });
    for (const type of ['server.staff.signed_in', 'identity.api_key.issued']) await b.add(scope, type, {}, { actor: PERSON });
    await b.add(scope, 'runtime.guard.input', { category: 'card_number', removed: 1 });
    await b.add(scope, 'orders.rule.changed', {});
    await node.delivery.deliver(scope);
  }
  const names = b.got.map(({ events }) => events.slice(1).map((event) => (event.user ?? event.actor.user).uid as string));
  assert.deepEqual(names.map((some) => [some.length, new Set(some).size]), [[2, 1], [2, 1]]);
  assert.notEqual(names[0]?.[0], names[1]?.[0]);
});

test('every type of the list is one the platform writes', () => {
  const packages = join(HERE, '..', '..');
  const sources = readdirSync(packages).flatMap((name) => readdirSync(join(packages, name, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts')).map((file) => [`${name}/${file.replaceAll('\\', '/')}`, readFileSync(join(packages, name, 'src', file), 'utf8')] as const));
  const others = sources.filter(([name]) => name !== 'server/security-export/events.ts').map(([, text]) => text).join('\n');
  // Put together from the kind of thing and what became of it (action-gateway/src/registry.ts).
  const composed = new Set(['action.connector.activated', 'action.connector.removed', 'action.connector.revoked']);
  assert.match(others, /type: `action\.\$\{spec\.name\}\.\$\{type\}`/);
  assert.deepEqual(Object.keys(SECURITY_EVENTS).filter((type) => !composed.has(type) && !others.includes(`'${type}'`)), []);
});

test('a worker brings what is recorded within a moment, serves others while one receiver hangs, and says how long one fails', async () => {
  const b = bench();
  const node = b.node('a');
  const tenants = Array.from({ length: 12 }, (_, index) => `demo-shop-${index}`);
  for (const id of tenants) {
    await b.store.platform.tenants.put(platformScope(), { id, displayName: id, status: 'active', mode: 'normal', locales: ['en'], defaultLocale: 'en', packIds: ['generic'], residency: 'local', autonomyCeiling: 'L3', createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString() } as never);
    b.environment[`${id}_SIEM`] = 'x';
    await node.set(tenantScope(id), { ...settingsOf(id), url: `https://93.184.215.14/${id}` }, { ...by, replaces: 0 });
  }
  const gauges: [string, number][] = [];
  const exporter = createExporter({ platform: b.store.platform, delivery: node.delivery, telemetry: { gauge: (_name, value, attributes) => void gauges.push([String((attributes as JsonObject)['ameen.tenant.id']), value]) }, log: () => undefined, now: () => b.clock.now(), tickMs: 5 });
  let free = (): void => undefined;
  const held = new Promise<void>((resolve) => (free = resolve));
  let broken = true;
  b.answer = ({ url }) => (url.endsWith('shop-0') ? held : url.endsWith('shop-1') && broken ? { status: 500 } : undefined);
  const until = async (what: string, holds: () => boolean): Promise<void> => {
    for (const end = Date.now() + 10_000; !holds(); ) {
      assert.ok(Date.now() < end, what);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await exporter.start();
  await until('the others are served', () => b.got.length >= 10 && gauges.length > 0);
  assert.deepEqual(gauges, [['demo-shop-1', 1]]);
  const seen = b.got.length;
  await b.add(tenantScope('demo-shop-5'), 'identity.api_key.issued');
  await until('a record wakes its tenant', () => b.got.length === seen + 1);
  // One that is switched on is served within seconds, although it was found without an export just before.
  const late = tenantScope('demo-shop-7');
  await node.set(late, null, { ...by, replaces: (await node.view(late)).version });
  await until('the end of one is sent', () => b.got.at(-1)?.events.at(-1).status_code === 'off');
  await b.add(late, 'orders.rule.changed');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await node.set(late, settingsOf('demo-shop-7'), { ...by, replaces: (await b.store.storage.kv.get(late, 'server.security_export', 'settings'))?.version ?? 0 });
  b.clock.advance(11_000);
  await until('it is found again before the next look at everybody', () => b.got.at(-1)?.events[0].metadata.event_code === 'security.export.configured' && b.got.at(-1)?.events.at(-1).status_code !== 'off');
  broken = false;
  b.clock.advance(61_000);
  await until('the one that failed is served', () => b.got.some(({ url }) => url.endsWith('shop-1')));
  await until('and said to work', () => gauges.at(-1)?.[1] === 0);
  const stopped = exporter.stop();
  free();
  await stopped;
  const all = b.got.length;
  await b.add(tenantScope('demo-shop-6'), 'identity.api_key.issued');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(b.got.length, all, 'nothing goes on after the stop');
});

test('that a messaging channel was turned on or off, a notice nobody signed and a sign-in on it that failed are events', () => {
  const kinds = ['voice.channel.configured', 'whatsapp.channel.configured', 'whatsapp.request.refused', 'whatsapp.sign_in.refused', 'call.channel.configured', 'call.request.refused', 'call.sign_in.refused'].map((type) => SECURITY_EVENTS[type]);
  assert.deepEqual(kinds.map((kind) => [kind?.as, kind?.blocked, kind?.failed]), [['entity', undefined, undefined], ['entity', undefined, undefined], ['finding', true, undefined], ['authentication', undefined, true], ['entity', undefined, undefined], ['finding', true, undefined], ['authentication', undefined, true]]);
});
