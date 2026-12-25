/** Everything between a request and its answer, with the real packs and the real modules, as a deployment composes them. For tests. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  SecretValue, createManualClock, cryptoRegistry, currentTenant, platformScope, tenantScope, withTenant,
  type ActionBinding, type ActionOutcome, type ConnectorDef, type JsonObject, type Principal, type Tenant, type TenantId,
} from '@ameen/kernel';
import { BINDING_KIND, CONNECTOR_KIND, createActionGateway, createOutbound, type TransportReply, type TransportRequest } from '@ameen/action-gateway';
import { createIdentity } from '@ameen/identity';
import { DEVELOPMENT_KEYS, createOverlays, createPackLoader, createPackRegistry } from '@ameen/packs';
import { createPolicy, type RuleSet } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust } from '@ameen/trust';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { repoRoot } from './helpers.js';

export const PACKS = join(repoRoot, 'packs');
export const TENANTS = { bank: 'demo-bank', generic: 'demo-shop', hospitality: 'demo-hotel' } as const;
export type PackId = keyof typeof TENANTS;
export const keys = DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
export const loader = createPackLoader({ trust: { keys, developmentKeys: 'accept' }, hooks: PACK_HOOKS });
export const START = Date.parse('2026-12-24T08:00:00.000Z');
const at = new Date(START).toISOString();

export const staff = (id: string, tenant: string, roles: readonly string[]): Principal => ({ kind: 'staff', id, tenantId: tenant as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: at });
export const tenantOf = (id: string, pack: string, mode: 'demo' | 'live'): Tenant => ({ id: id as TenantId, displayName: id, mode, status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [pack], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at });

/** Everything between a request and its answer, for the demo tenants of two packs. */
export async function world(t: TestContext, packIds: readonly PackId[], mode: 'demo' | 'live' = 'demo', transport?: (request: TransportRequest) => Promise<TransportReply>) {
  const clock = createManualClock(START);
  const store = new MemoryStore({ clock });
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger' }).privateKey));
  const trust = createTrust({ storage: store.storage, signer, clock, checkpointEvery: 100 });
  const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
  const policy = createPolicy({ storage: store.storage, ledger: trust.ledger, identity, clock });
  const loaded = await loader.loadAll(PACKS, packIds);
  const overlays = createOverlays({ storage: store.storage, ledger: trust.ledger, identity, packs: loaded, clock, crypto: cryptoRegistry });
  policy.approvals.register(overlays.changeKind);
  const tenants = new Map(packIds.map((id) => [TENANTS[id] as string, tenantOf(TENANTS[id], id, mode)]));
  const packs = createPackRegistry({ packs: loaded, installed: async () => currentTenant().packIds, overlays });
  const outbound = createOutbound({ transport: transport ?? (async () => assert.fail('nothing is sent anywhere')), resolver: async () => [{ address: '93.184.215.14', family: 4 }] });
  const gateway = createActionGateway({ storage: store.storage, ledger: trust.ledger, policy: policy.engine, packs, identity, clock, hooks: packs.hooks, fixtures: packs.fixtures, connectors: { outbound }, secrets: { resolve: async () => new SecretValue('unused') } });
  for (const kind of gateway.changeKinds) policy.approvals.register(kind);
  for (const [id, tenant] of tenants) {
    const scope = tenantScope(id);
    await store.platform.tenants.put(platformScope(), tenant);
    for (const [person, roles] of [['alice', ['engineer', 'risk']], ['bob', ['engineer', 'risk', 'tenant_admin']]] as const) await identity.roles.assign(scope, { subject: { kind: 'staff', id: person }, roles, by: staff('admin', id, ['tenant_admin']) });
    const rules = loaded.find((pack) => pack.id === tenant.packIds[0])?.content.rules as unknown as RuleSet;
    await policy.ruleSets.store(scope, rules, staff('alice', id, ['engineer', 'risk']));
    await policy.ruleSets.bootstrap(scope, rules.version, staff('bob', id, ['risk']));
  }
  t.after(() => store.platform.close(platformScope()));
  let n = 0;
  const as = <T>(tenant: string, fn: () => Promise<T>): Promise<T> => withTenant(tenants.get(tenant) as Tenant, fn);
  const customer = { id: 'cust-7', authLevel: 'step_up' } as const;
  const base = { customer, actor: { kind: 'agent', id: 'agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } } as const, channel: { kind: 'web' } as const, strategyLevel: 'L3' as const };
  /** Proposes as alice, approves as bob: the whole path of a change. */
  const approve = async (tenant: string, kind: string, payload: JsonObject): Promise<void> => as(tenant, async () => {
    const scope = tenantScope(tenant);
    const [alice, bob] = [staff('alice', tenant, ['engineer', 'risk']), staff('bob', tenant, ['engineer', 'risk', 'tenant_admin'])];
    const change = await policy.approvals.submit(scope, { kind, payload, reason: 'connect', maker: alice });
    await policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
    await policy.approvals.apply(scope, change.id, { by: alice });
  });
  return {
    connect: async (tenant: string, connector: ConnectorDef): Promise<void> => approve(tenant, CONNECTOR_KIND, (await as(tenant, () => gateway.connectors.propose(tenantScope(tenant), connector, staff('alice', tenant, ['engineer'])))).payload),
    bind: async (tenant: string, binding: ActionBinding): Promise<void> => approve(tenant, BINDING_KIND, (await as(tenant, () => gateway.bindings.propose(tenantScope(tenant), binding, staff('alice', tenant, ['engineer'])))).payload),
    loaded, packs, policy, overlays, as, approve,
    request: (tenant: string, actionId: string, args: JsonObject, sessionId = `s-${(n += 1)}`): Promise<ActionOutcome> => as(tenant, () => gateway.request(tenantScope(tenant), { ...base, actionId, args, sessionId, turnId: 'turn-1', idempotencyKey: `key-${(n += 1)}` })),
    confirm: (tenant: string, token: string, sessionId: string): Promise<ActionOutcome> => as(tenant, () => gateway.confirm(tenantScope(tenant), { token, accepted: true, actor: { kind: 'customer', id: 'cust-7' }, customer, sessionId, turnId: 'turn-2' })),
  };
}
