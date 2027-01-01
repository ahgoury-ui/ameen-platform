/** What serves the console: its files and what the page may do, the names of its cookies, the proof of a host name, and the caretaker. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { currentTenant, tenantIdOf, tryCurrentTenantContext, type Tenant, type TenantScope } from '@ameen/kernel';
import { createCaretaker, type CaretakerOptions } from '../src/caretaker.js';
import { createHostProof } from '../src/host-proof.js';
import { loadConsole } from '../src/http/console-assets.js';
import { isSecureHost } from '../src/http/sign-in.js';
import { parseOperatorSettings } from '../src/settings.js';
import { startServer } from '../src/server.js';

/** Keeps what was answered. */
function answer(): { readonly response: ServerResponse; readonly seen: { status: number; headers: Record<string, string>; body: string } } {
  const seen = { status: 0, headers: {} as Record<string, string>, body: '' };
  const response = { headersSent: false, destroyed: false, writeHead: (status: number, headers: Record<string, string>) => void Object.assign(seen, { status, headers }), end: (body: unknown) => void (seen.body = String(body)) };
  return { response: response as unknown as ServerResponse, seen };
}

test('the console is served from a fixed list of files, and its page may run nothing but them', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'console-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const before = answer();
  (await loadConsole(directory)).page(before.response);
  assert.equal(before.seen.status, 404, 'not built, so not there; the server runs all the same');
  await mkdir(join(directory, 'assets'));
  for (const [name, text] of [['index.html', '<!doctype html>'], ['assets/index-a1_B-2.js', 'run()'], ['assets/index-c3.css', 'a{}'], ['assets/index-a1.js.map', '{}'], ['assets/.env', 'SECRET=1'], ['secret.txt', 'no']] as const) await writeFile(join(directory, name), text);
  const assets = await loadConsole(directory);
  const script = answer();
  assert.equal(assets.serve('/admin/assets/index-a1_B-2.js', script.response), true);
  assert.deepEqual([script.seen.body, script.seen.headers['content-type'], script.seen.headers['x-content-type-options']], ['run()', 'text/javascript; charset=utf-8', 'nosniff']);
  for (const path of ['/admin/assets/index-a1.js.map', '/admin/assets/.env', '/admin/assets/../secret.txt', '/admin/assets/', '/admin/index-c3.css', '/admin/assets/__proto__']) assert.equal(assets.serve(path, answer().response), false, path);
  const page = answer();
  assets.page(page.response);
  const policy = page.seen.headers['content-security-policy'] ?? '';
  for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'"]) assert.ok(policy.split('; ').includes(part), part);
  assert.doesNotMatch(policy, /unsafe|\*|https?:|data:|blob:/);
  assert.deepEqual([page.seen.headers['x-frame-options'], page.seen.headers['cache-control'], page.seen.headers['cross-origin-opener-policy']], ['DENY', 'no-store', 'same-origin']);
});

test('the cookies are bound to one host over https, except on this machine and never so in production', () => {
  assert.deepEqual(['demo-shop.example', 'demo-shop.example:8080', 'localhost.evil.example', '10.0.0.7'].map((host) => isSecureHost(host, false)), [true, true, true, true]);
  assert.deepEqual(['localhost:8080', 'demo-shop.localhost:8080', '127.0.0.1:1'].map((host) => isSecureHost(host, false)), [false, false, false]);
  assert.equal(isSecureHost('demo-shop.localhost:8080', true), true);
});

test('settings given as a value are not for production, and the console\'s host and the secrets of keys are checked', async () => {
  const production = { environment: 'production', trust: { signingKeyRef: 'env:SIGNING_KEY' }, store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, keys: { directory: './keys', wrappingKeyRef: 'env:WRAPPING_KEY' }, model: { provider: 'main', routesPath: './routes.json' }, packs: { trustedKeysPath: './keys.json' }, server: { trustedProxies: ['none'], readerSocket: './reader.sock' } };
  for (const config of [production, { server: { settingsPath: './settings.json' } }]) await assert.rejects(startServer({ config, settings: { consoleHost: 'platform.example' } }), /the settings of the operator come from their file/);
  const read = (value: unknown) => parseOperatorSettings(JSON.stringify(value), ['env']);
  const sound = read({ consoleHost: 'platform.example', apiKeyPeppers: ['env:PEPPER'] });
  assert.deepEqual([sound.consoleHost, sound.apiKeyPeppers], ['platform.example', ['env:PEPPER']]);
  for (const value of [{ consoleHost: 'https://platform.example' }, { consoleHost: '' }, { apiKeyPeppers: ['the-secret-itself'] }, { apiKeyPeppers: 'env:PEPPER' }]) assert.throws(() => read(value), { code: 'validation_failed' }, JSON.stringify(value));
});

test('a host name is proven by a record that says exactly what was asked for; one that cannot be read proves nothing', async () => {
  const prove = createHostProof(async (name) => (name === '_ameen-host.a.example' ? ['v=spf1', 'ameen-host=abc'] : Promise.reject(new Error('no such name'))), () => undefined);
  assert.deepEqual([await prove('_ameen-host.a.example', 'ameen-host=abc'), await prove('_ameen-host.a.example', 'ameen-host=ab'), await prove('_ameen-host.b.example', 'ameen-host=abc')], [true, false, false]);
});

test('the caretaker looks after every tenant in service, and one in trouble does not keep it from the next', async () => {
  const visited: string[] = [];
  const events: [string, unknown][] = [];
  let tidied = 0;
  let used = 0;
  let trials = 0;
  const [kept, counted]: [string[], string[]] = [[], []];
  const gauged: unknown[] = [];
  const tenants = ['a-shop', 'b-shop', 'c-shop', 'd-shop'].map((id) => ({ id, status: id === 'c-shop' ? 'suspended' : 'active' }) as unknown as Tenant);
  const options = {
    platform: { tenants: { list: async (_scope: unknown, { cursor }: { cursor?: string }) => (cursor === undefined ? { items: tenants.slice(0, 2), cursor: 'more' } : { items: tenants.slice(2) }) } },
    trust: {
      retention: { getSchedule: async (scope: TenantScope) => (tenantIdOf(scope) === 'a-shop' ? Promise.reject(new Error('its store is away')) : { version: 1 }), schedulePurge: async (scope: TenantScope) => void visited.push(tenantIdOf(scope)) },
      requests: { sweepOverdue: async () => [{}] },
    },
    gateway: { unfinished: { list: async (_scope: unknown, { cursor }: { cursor?: string }) => (cursor === undefined ? { items: [{}, {}], cursor: 'x' } : { items: [{}] }) } },
    tidy: async () => (tidied += 1),
    tendKnowledge: async () => Promise.reject(new Error('a source is broken')),
    tendFigures: async (scope: TenantScope) => (counted.push(tenantIdOf(scope)), Promise.reject(new Error('its figures cannot be kept'))),
    tendUsage: async () => ((used += 1), Promise.reject(new Error('the usage of one cannot be counted'))),
    tendTrials: async () => ((trials += 1), Promise.reject(new Error('a trial cannot be ended'))),
    tidyTenant: async (scope: TenantScope) => (kept.push(tenantIdOf(scope)), 0),
    log: (_level: string, event: string, fields: unknown) => void events.push([event, fields]),
    telemetry: { gauge: (name: string, value: number) => void gauged.push([currentTenant().id, name, value]) },
  } as unknown as CaretakerOptions;
  const caretaker = createCaretaker(options);
  assert.deepEqual(await caretaker.round(), { unfinishedWrites: 6, lateRequests: 2 });
  assert.deepEqual(visited, ['b-shop', 'd-shop']);
  assert.deepEqual(gauged, [['b-shop', 'ameen.actions.unfinished', 3], ['d-shop', 'ameen.actions.unfinished', 3]], 'each in the flow of its tenant');
  assert.deepEqual((await caretaker.round(), caretaker.found()), { unfinishedWrites: 6, lateRequests: 4 }, 'unfinished as they are now, late ones since the start');
  assert.deepEqual(events.filter(([event]) => event === 'caretaker.tenant.failed').map(([, fields]) => (fields as { tenant: string }).tenant), ['a-shop', 'a-shop']);
  assert.deepEqual([used, events.filter(([event]) => event === 'usage.tend.failed').length], [2, 2], 'usage is tended once a round, and trouble with it is in the log and in nobody\'s way');
  assert.deepEqual([trials, events.filter(([event]) => event === 'trials.tend.failed').length], [2, 2], 'and so are trials');
  assert.equal(tidied, 2, 'what the platform kept for requests that are over goes as well');
  assert.deepEqual(kept, ['b-shop', 'd-shop', 'b-shop', 'd-shop'], 'and what was kept for one tenant');
  assert.deepEqual(counted, kept, 'its figures are counted, and trouble with them is no trouble for the rest');
  await caretaker.stop();
});

test('writes with an unknown outcome are said of a tenant while it is in service: one that is suspended or gone has none, so no alarm stays on', async () => {
  const gauged: unknown[] = [];
  let items: { readonly id: string; readonly status: string }[] = ['a-shop', 'b-shop', 'c-shop', 'd-shop'].map((id) => ({ id, status: 'active' }));
  let away = '';
  const caretaker = createCaretaker({
    platform: { tenants: { list: async () => ({ items }) } },
    trust: { retention: { getSchedule: async (scope: TenantScope) => (tenantIdOf(scope) === away ? Promise.reject(new Error('its store is away')) : undefined) }, requests: { sweepOverdue: async () => [] } },
    gateway: { unfinished: { list: async (scope: TenantScope) => ({ items: tenantIdOf(scope) === 'd-shop' ? [] : [{}] }) } },
    tidy: async () => 0, tidyTenant: async () => 0, tendKnowledge: async () => undefined, tendFigures: async () => undefined, tendUsage: async () => undefined, tendTrials: async () => undefined, log: () => undefined,
    telemetry: { gauge: (_name: string, value: number, attributes: { 'ameen.tenant.id'?: string } = {}) => void gauged.push([tryCurrentTenantContext()?.tenant.id ?? attributes['ameen.tenant.id'], value]) },
  } as unknown as CaretakerOptions);
  const round = async (): Promise<unknown[]> => (gauged.splice(0), await caretaker.round(), [...gauged]);
  assert.deepEqual(await round(), [['a-shop', 1], ['b-shop', 1], ['c-shop', 1], ['d-shop', 0]]);
  items = [{ id: 'a-shop', status: 'suspended' }, { id: 'b-shop', status: 'active' }];
  away = 'b-shop';
  assert.deepEqual(await round(), [['a-shop', 0], ['c-shop', 0]], 'one that could not be looked at keeps what was known');
  assert.deepEqual(await round(), [], 'said once');
  items = [{ id: 'a-shop', status: 'active' }];
  assert.deepEqual(await round(), [['a-shop', 1], ['b-shop', 0]], 'back in service, and looked at again');
});
