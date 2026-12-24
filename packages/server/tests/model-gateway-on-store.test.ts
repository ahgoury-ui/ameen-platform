/**
 * The model gateway on the real store, ledger and identity: budgets counted by two nodes at once,
 * the cache and the usage ledger per tenant, and refusals in a ledger whose chain verifies.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SecretValue, createManualClock, cryptoRegistry, platformScope, tenantScope, withTenant, type ManualClock, type ModelRequest, type Principal, type Tenant, type TenantId } from '@ameen/kernel';
import { createIdentity } from '@ameen/identity';
import { createModelGateway, loadGatewayConfig, type Fetcher, type ModelGateway, type TenantModelSettings } from '@ameen/model-gateway';
import { MemoryStore, SqliteStore, type StoreAdapter } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust, verifyLedgerExport } from '@ameen/trust';

const START = Date.parse('2026-12-24T08:00:00.000Z');
const [SHOP, HOTEL] = ['demo-shop', 'demo-hotel'];
const at = new Date(START).toISOString();
const staff = (roles: readonly string[]): Principal => ({ kind: 'staff', id: 'staff-admin', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: at });
const tenant = (id: string): Tenant => ({ id: id as TenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: true, home: 'home-1', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at });

type Open = (t: TestContext, clock: ManualClock) => Promise<readonly StoreAdapter[]>;
const ADAPTERS: Readonly<Record<string, Open>> = {
  memory: async (_t, clock) => {
    const store = new MemoryStore({ clock });
    return [store, store];
  },
  sqlite: async (t, clock) => {
    const directory = mkdtempSync(join(tmpdir(), 'ameen-model-'));
    const stores = [1, 2].map(() => new SqliteStore({ path: join(directory, 'store.db'), clock, durable: false }));
    await stores[0]?.platform.migrate(platformScope());
    t.after(async () => {
      for (const store of stores) await store.platform.close(platformScope());
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    return stores;
  },
};

const config = loadGatewayConfig({
  providers: { near: { kind: 'openai-compatible', endpoint: 'https://near.example', region: 'home-1', credentialRef: 'env:KEY' }, far: { kind: 'openai-compatible', endpoint: 'https://far.example', region: 'abroad-1', credentialRef: 'env:KEY' } },
  routes: [{ id: 'home', provider: 'near', model: 'm', tier: 'a', price: { input: '1', output: '1' } }, { id: 'away', provider: 'far', model: 'm', tier: 'b' }],
  tasks: { compose: ['a', 'b'], judge: ['b'] },
  cache: { ttlMs: 60_000, tasks: ['compose'] },
  defaults: { allowedRoutes: '*', budgets: 'unlimited' },
});
const ask = (content: string, task: ModelRequest['task'] = 'compose'): ModelRequest => ({ task, messages: [{ role: 'user', content }], maxOutputTokens: 100 });

for (const [name, open] of Object.entries(ADAPTERS)) {
  test(`${name}: budgets over two nodes, settings, cache, usage and refusals`, async (t) => {
    const clock = createManualClock(START);
    const stores = await open(t, clock);
    const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger-2026' }).privateKey));
    const sent: string[] = [];
    const fetcher: Fetcher = async (url, init) => {
      sent.push(`${url} ${init.body ?? ''}`);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'For [ANON_EMAIL_1]' }, finish_reason: 'stop' }], usage: { prompt_tokens: 60, completion_tokens: 40 } }));
    };
    const nodes = stores.map((store) => {
      const trust = createTrust({ storage: store.storage, signer, clock });
      const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
      return { trust, gateway: createModelGateway({ config, storage: store.storage, ledger: trust.ledger, identity, secrets: { resolve: async () => new SecretValue('k') }, fetcher, clock }) };
    });
    const [first, second] = nodes as [(typeof nodes)[number], (typeof nodes)[number]];
    for (const id of [SHOP, HOTEL]) await stores[0]?.platform.tenants.put(platformScope(), tenant(id));
    const as = <T>(id: string, fn: () => Promise<T>): Promise<T> => withTenant(tenant(id), fn);
    const shop = tenantScope(SHOP);
    const generate = (gateway: ModelGateway, request: ModelRequest, id = SHOP): Promise<string> => as(id, async () => (await gateway.model.generate(tenantScope(id), request)).content);

    const settings: TenantModelSettings = { allowedRoutes: ['home', 'away'], budgets: { daily: { tokens: 1000 } }, cache: true };
    await assert.rejects(as(SHOP, () => first.gateway.settings.put(shop, settings, { by: staff(['auditor']), ifVersion: 0 })), { code: 'forbidden' });
    await as(SHOP, () => first.gateway.settings.put(shop, settings, { by: staff(['tenant_admin']), ifVersion: 0 }));

    // Each call uses 100 tokens and reserves some 400 to 500 before it.
    const results = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => generate((nodes[i % 2] as typeof first).gateway, ask(`Question ${i}`))));
    const served = results.filter((result) => result.status === 'fulfilled').length;
    assert.ok(served >= 2 && served <= 10, `${served} served`);
    for (const result of results) if (result.status === 'rejected') assert.equal((result.reason as { code: string }).code, 'budget_exhausted');
    assert.equal((await as(SHOP, () => second.gateway.spent(shop))).day.tokens, served * 100);
    assert.equal((await as(SHOP, () => second.gateway.usage.read(shop, { limit: 100 }))).length, served);

    clock.advance(86_400_000);
    assert.equal(await generate(first.gateway, ask('I am a@mail.example')), 'For a@mail.example');
    const before = sent.length;
    assert.equal(await generate(second.gateway, ask('I am b@mail.example')), 'For b@mail.example', 'from the cache the other node filled');
    assert.equal(sent.length, before);
    assert.equal(await generate(second.gateway, ask('I am a@mail.example'), HOTEL), 'For a@mail.example');
    assert.equal(sent.length, before + 1, 'not from the cache of another tenant');

    await assert.rejects(generate(first.gateway, ask('Hello', 'judge')), { code: 'residency_violation' });
    assert.ok(sent.every((one) => one.startsWith('https://near.example') && !one.includes('@mail.example')));
    const keys = await signer.publicKeys();
    const exported: string[] = [];
    for await (const line of first.trust.ledger.export(shop)) exported.push(line);
    assert.deepEqual(verifyLedgerExport(exported, { trustedKeys: keys, expectLedger: `tenant/${SHOP}` }).findings, []);
    assert.match(exported.join('\n'), /model\.settings\.changed/);
    assert.match(exported.join('\n'), /"reason":"residency"/);
    assert.doesNotMatch(exported.join('\n'), /mail\.example/);
  });
}
