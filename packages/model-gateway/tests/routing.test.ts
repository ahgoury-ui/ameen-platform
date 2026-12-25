/** Acceptance: a residency violation is refused. And the other rules that decide which route a call takes. */
import { ErrorCodes, SecretValue, withTenant, tenantScope } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadGatewayConfig } from '../src/index.js';
import { ADMIN, FakeLedger, HELLO, HOTEL, SHOP, body, chat, collect, configOf, events, json, refuses, tenantOf, world } from './fakes.js';

const atHome = tenantOf(SHOP, { residency: { restrict: true, home: 'home-1', allowed: [] } });
const down = ({ url }: { url: string }): Response => (url.startsWith('https://near') ? json({}, 503) : json(chat('from afar')));

test('residency: a call that only a foreign region could serve is refused, with a record and without a request', async () => {
  const w = world();
  await refuses(w.ask({ task: 'classify' }, atHome), ErrorCodes.RESIDENCY_VIOLATION, 'residency');
  await refuses(w.read({ task: 'classify' }, atHome), ErrorCodes.RESIDENCY_VIOLATION, 'residency');
  assert.equal(w.net.sent.length, 0);
  assert.deepEqual(w.ledger.refusals(), ['residency', 'residency']);
  assert.deepEqual(w.ledger.entries[0]?.data['rejected'], [{ route: 'small', reason: 'residency' }]);
});

test('residency: when the route at home fails, the call fails; it does not leave the region', async () => {
  const w = world({ answer: down });
  await refuses(w.ask({}, atHome), ErrorCodes.UNAVAILABLE, 'provider_unavailable');
  assert.deepEqual(w.net.sent.map(({ url }) => new URL(url).host), ['near.example']);
  // The same failure without a restriction is served by the other route.
  assert.equal((await w.ask()).content, 'from afar');
});

test('residency: a provider whose region is not known is not allowed, and a region the tenant allows is', async () => {
  const providers = { near: { kind: 'openai-compatible', endpoint: 'https://near.example', credentialRef: 'none' }, far: { kind: 'openai-compatible', endpoint: 'https://far.example', credentialRef: 'none', region: 'abroad-1' } };
  const w = world({ config: configOf({ providers }) });
  await refuses(w.ask({}, atHome), ErrorCodes.RESIDENCY_VIOLATION);
  const wider = tenantOf(SHOP, { residency: { restrict: true, home: 'home-1', allowed: ['abroad-1'] } });
  assert.equal((await w.ask({}, wider)).route.region, 'abroad-1');
});

test('residency holds for embeddings, and vectors never come from another model', async () => {
  const w = world({ answer: () => json({ data: [{ index: 0, embedding: [1] }] }) });
  const abroad = tenantOf(SHOP, { residency: { restrict: true, home: 'elsewhere', allowed: [] } });
  await refuses(w.as((scope) => w.gateway.model.embed(scope, { texts: ['a'] }), abroad), ErrorCodes.RESIDENCY_VIOLATION);
  const routes = [
    { id: 'v1', provider: 'near', use: 'embedding', model: 'one', tier: 'large' },
    { id: 'v2', provider: 'far', use: 'embedding', model: 'two', tier: 'large' },
    { id: 'v3', provider: 'far', use: 'embedding', model: 'one', tier: 'large' },
  ];
  const mixed = world({ config: configOf({ routes, tasks: { embed: ['large'] } }), answer: (_sent, index) => (index === 0 ? json({}, 503) : json({ data: [{ index: 0, embedding: [1] }] })) });
  assert.equal((await mixed.as((scope) => mixed.gateway.model.embed(scope, { texts: ['a'] }))).route.modelRef, 'v3');
});

test('a tenant uses only the routes on its list, also as a fallback', async () => {
  const w = world({ answer: down });
  await w.as((scope) => w.gateway.settings.put(scope, { allowedRoutes: ['large'], budgets: 'unlimited' }, { by: ADMIN, ifVersion: 0 }));
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'provider_unavailable');
  assert.equal(w.net.sent.length, 1);
  await refuses(w.ask({ task: 'classify' }), ErrorCodes.POLICY_DENIED, 'no_allowed_route');
  await refuses(w.ask({ task: 'judge' }), ErrorCodes.UNAVAILABLE, 'no_route_for_task');
  assert.equal(w.net.sent.length, 1);
});

test('settings: they need the permission, a record comes first, and an unreadable one refuses the call', async () => {
  const denied = world({ identity: { authorize: async () => { throw new Error('no'); } } as never });
  await assert.rejects(denied.as((scope) => denied.gateway.settings.put(scope, { allowedRoutes: '*', budgets: 'unlimited' }, { by: ADMIN, ifVersion: 0 })));
  assert.equal(denied.storage.documentRows.size, 0);
  const ledger = new FakeLedger();
  ledger.failing = true;
  const unrecorded = world({ ledger });
  await assert.rejects(unrecorded.as((scope) => unrecorded.gateway.settings.put(scope, { allowedRoutes: '*', budgets: 'unlimited' }, { by: ADMIN, ifVersion: 0 })));
  assert.equal(unrecorded.storage.documentRows.size, 0);
  const w = world();
  w.storage.documentRows.set(`${SHOP}|model.settings|current`, { value: { allowedRoutes: '*' }, version: 1 });
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'settings_unavailable');
  w.storage.documentRows.clear();
  w.storage.failing = (call) => call.startsWith('documents.get');
  await refuses(w.ask(), ErrorCodes.UNAVAILABLE, 'settings_unavailable');
  assert.equal(w.net.sent.length, 0);
});

test('attempts: a passing failure is tried again after a growing pause, a lasting one is not', async () => {
  const limits = { attempts: 3, backoffMs: 100, maxBackoffMs: 4000 };
  const busy = world({ config: configOf({ limits }), answer: (_sent, index) => (index < 2 ? json({}, 503) : json(chat('ok'))) });
  assert.equal((await busy.ask()).route.fallbackDepth, 0);
  assert.deepEqual(busy.time.pauses, [100, 200]);
  const told = world({ config: configOf({ limits }), answer: (_sent, index) => (index === 0 ? json({}, 429, { 'retry-after': '3' }) : json(chat('ok'))) });
  await told.ask();
  assert.deepEqual(told.time.pauses, [3000]);
  // Asked to wait longer than a call should, the gateway goes on to the next route.
  const long = world({ config: configOf({ limits }), answer: (_sent, index) => (index === 0 ? json({}, 429, { 'retry-after': '60' }) : json(chat('ok'))) });
  assert.equal((await long.ask()).route.modelRef, 'small');
  assert.deepEqual(long.time.pauses, []);
  const wrong = world({ config: configOf({ limits }), answer: (_sent, index) => (index === 0 ? json({}, 400) : json(chat('ok'))) });
  assert.equal((await wrong.ask()).route.fallbackDepth, 1);
});

test('a route that cannot do what the call needs is left out', async () => {
  const routes = [
    { id: 'plain', provider: 'near', model: 'm1', tier: 'large', features: { tools: false, schema: 'none' } },
    { id: 'able', provider: 'far', model: 'm2', tier: 'large', features: { forcedTools: false } },
  ];
  const tools = [{ name: 'a', description: '', parameters: {} }];
  const w = world({ config: configOf({ routes, tasks: { compose: ['large'] } }) });
  assert.equal((await w.ask({ tools })).route.modelRef, 'able');
  await refuses(w.ask({ tools, toolChoice: 'required' }), ErrorCodes.UNAVAILABLE, 'no_capable_route');
});

test('credentials: a missing one is recorded; the call goes on only to a route that is permitted anyway', async () => {
  const secrets = { resolve: async (_scope: unknown, ref: string) => { if (ref === 'env:NEAR_KEY') throw new Error('hunter2 is wrong'); return new SecretValue('ok'); } };
  const w = world({ secrets });
  assert.equal((await w.ask()).route.modelRef, 'small');
  assert.equal(w.ledger.entries[0]?.type, 'model.credential_missing');
  await refuses(w.ask({}, atHome), ErrorCodes.CREDENTIAL_MISSING, 'credential_unavailable');
  assert.doesNotMatch(JSON.stringify([w.ledger.entries, w.usage()]), /hunter2/);
  assert.ok(w.net.sent.every(({ url }) => url.startsWith('https://far')));
});

test('without a tenant, for another tenant, or for one that is suspended, there is no call', async () => {
  const w = world();
  const { model } = w.gateway;
  await refuses(model.generate(tenantScope(SHOP), HELLO), ErrorCodes.TENANT_MISSING);
  await refuses(collect(model.stream(tenantScope(SHOP), HELLO)), ErrorCodes.TENANT_MISSING);
  await refuses(model.generate(undefined as never, HELLO), ErrorCodes.TENANT_SCOPE_VIOLATION);
  const foreign = tenantScope(HOTEL);
  await refuses(withTenant(tenantOf(SHOP), () => model.generate(foreign, HELLO)), ErrorCodes.TENANT_SCOPE_VIOLATION);
  assert.equal(w.ledger.refusals('platform').length, 4);
  await refuses(w.ask({}, tenantOf(SHOP, { status: 'suspended' })), ErrorCodes.POLICY_DENIED, 'tenant_inactive');
  assert.equal(w.net.sent.length, 0);
});

test('a refusal stands when its record cannot be written, and that is counted', async () => {
  const w = world();
  w.ledger.failing = true;
  await refuses(w.ask({ task: 'classify' }, atHome), ErrorCodes.RESIDENCY_VIOLATION);
  assert.equal(w.gateway.health().auditFailures, 1);
});

test('requests that make no sense are refused before anything is sent', async () => {
  const w = world({ config: configOf({ limits: { attempts: 1, maxRequestBytes: 2000 } }) });
  const tool = { name: 'a', description: '', parameters: {} };
  const bad: Parameters<typeof w.ask>[0][] = [
    { task: 'other' as never }, { messages: [] }, { messages: [{ role: 'user', content: 'x'.repeat(3000) }] }, { messages: [{ role: 'user', content: '\ud800' }] }, { tools: [tool, tool] },
    { toolChoice: 'required' }, { tools: [tool], toolChoice: { name: 'b' } }, { maxOutputTokens: 0 }, { temperature: 3 }, { timeoutMs: -1 }, { output: { name: 'x', schema: { pattern: '(a+)+$' } } },
  ];
  for (const request of bad) await refuses(w.ask(request), ErrorCodes.VALIDATION_FAILED);
  assert.equal(w.net.sent.length, 0);
});

test('tool names no provider accepts are changed on the way out and back, and a tool that was not offered is refused', async () => {
  const called = (name: string) => (): Response => json({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ function: { name, arguments: '{}' } }] } }] });
  const tools = [{ name: 'a.b', description: '', parameters: {} }, { name: 'a_b', description: '', parameters: {} }];
  const w = world({ answer: called('a_b_2') });
  assert.equal((await w.ask({ tools })).toolCalls[0]?.name, 'a.b');
  await refuses(world({ answer: called('delete_all') }).ask({ tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  await refuses(world({ answer: called('a_b') }).ask({ tools, toolChoice: 'none' }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
});

test('configuration: every mistake is named, and a value where a reference belongs is not repeated', () => {
  const load = (changes: Record<string, unknown>): string => {
    try {
      configOf(changes);
    } catch (error) {
      return JSON.stringify([(error as Error).message, (error as { details?: unknown }).details]);
    }
    return '';
  };
  const provider = { kind: 'openai-compatible', endpoint: 'https://a.example', credentialRef: 'env:A' };
  const problem = load({ providers: { near: { ...provider, credentialRef: 'sk-raw-value' }, far: { ...provider, endpoint: 'http://a.example' } } });
  assert.match(problem, /near\.credentialRef/);
  assert.match(problem, /far\.endpoint/);
  assert.doesNotMatch(problem, /sk-raw-value/);
  assert.match(load({ providers: { near: { ...provider, endpoint: 'http://169.254.169.254/v1', allowHttp: true }, far: provider } }), /metadata/);
  assert.match(load({ defaults: { allowedRoutes: '*' } }), /budgets/);
  assert.match(load({ tasks: { compose: ['nowhere'] } }), /compose/);
  assert.match(load({ surprise: 1 }), /surprise/);
  assert.throws(() => loadGatewayConfig(undefined));
});

test('a stream that has given something to the caller is never started again elsewhere', async () => {
  const w = world({ config: configOf({ limits: { attempts: 3 } }), answer: () => body(events(['Half an ans'], false)) });
  const got: string[] = [];
  await refuses(w.as(async (scope) => { for await (const event of w.gateway.model.stream(scope, HELLO)) if (event.kind === 'text_delta') got.push(event.text); }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  assert.deepEqual(got, ['Half an ans']);
  assert.equal(w.net.sent.length, 1);
  // Nothing given yet: the next route may serve.
  const early = world({ answer: (_sent, index) => (index === 0 ? json({}, 503) : body(events(['Whole']))) });
  assert.equal((await early.read()).length, 2);
});

test('settings: a preview says what would hold and whether it only takes away, and changes nothing', async () => {
  const w = world();
  const preview = (settings: unknown) => w.as((scope) => w.gateway.settings.preview(scope, settings));
  const own = { allowedRoutes: ['large'], budgets: { daily: { tokens: 500 } }, maxOutputTokens: 100 } as const;
  assert.deepEqual([(await preview(own)).tightens, (await preview(own)).version], [true, 0]);
  await w.as((scope) => w.gateway.settings.put(scope, own, { by: ADMIN, ifVersion: 0 }));
  const cases: readonly [string, object, boolean][] = [
    ['the same', own, true],
    ['less to spend', { ...own, budgets: { daily: { tokens: 400 } } }, true],
    ['a further limit', { ...own, budgets: { daily: { tokens: 500 }, monthly: { tokens: 900 } } }, true],
    ['more fields hidden', { ...own, personalFields: ['room'] }, true],
    ['more to spend', { ...own, budgets: { daily: { tokens: 501 } } }, false],
    ['no budget', { ...own, budgets: 'unlimited' }, false],
    ['a further route', { ...own, allowedRoutes: ['small', 'large'] }, false],
    ['longer answers', { ...own, maxOutputTokens: 200 }, false],
    ['one tighter and one looser', { ...own, maxOutputTokens: 50, budgets: 'unlimited' }, false],
  ];
  for (const [name, settings, tightens] of cases) assert.equal((await preview(settings)).tightens, tightens, name);
  await assert.rejects(preview({ allowedRoutes: '*' }));
  assert.equal((await w.as((scope) => w.gateway.settings.get(scope))).version, 1);
});
