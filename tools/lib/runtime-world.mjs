/**
 * The turn engine with everything below it, as a deployment composes them, in memory and without
 * a network: store, ledger, identity, policy, packs, both gateways and the runtime. For the
 * evaluation stage and for tests. The server (the composition root of a deployment) is not built
 * here; nothing of this is served to anybody.
 */
import { SecretValue, createManualClock, cryptoRegistry, currentTenant, platformScope, tenantScope, withTenant } from '@ameen/kernel';
import { BINDING_KIND, CONNECTOR_KIND, createActionGateway, createOutbound } from '@ameen/action-gateway';
import { createAgentRuntime } from '@ameen/agent-runtime';
import { createIdentity } from '@ameen/identity';
import { createKnowledge, createTextReader } from '@ameen/knowledge';
import { createModelGateway, offlineGatewayConfig } from '@ameen/model-gateway';
import { DEVELOPMENT_KEYS, createOverlays, createPackLoader, createPackRegistry, synonymsOf } from '@ameen/packs';
import { createPolicy } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { availableSigningAlgorithms, createLocalSigner, createTrust } from '@ameen/trust';

export const WORLD_START = Date.parse('2026-12-24T08:00:00.000Z');
const at = new Date(WORLD_START).toISOString();

/**
 * @param {string} id
 * @param {string} packId
 * @param {Partial<import('@ameen/kernel').Tenant>} [changes]
 * @returns {import('@ameen/kernel').Tenant}
 */
export function demoTenant(id, packId, changes = {}) {
  return { id: /** @type {import('@ameen/kernel').TenantId} */ (id), displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [packId], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, ...changes };
}

/**
 * @param {string} id
 * @param {string} tenant
 * @param {readonly string[]} roles
 * @returns {import('@ameen/kernel').Principal}
 */
const staff = (id, tenant, roles) => ({ kind: 'staff', id, tenantId: /** @type {import('@ameen/kernel').TenantId} */ (tenant), authLevel: 'authenticated', roles, scopes: [], authenticatedAt: at });

/**
 * @typedef {object} WorldOptions
 * @property {string} packsDir the directory that holds the packs
 * @property {readonly string[]} packIds
 * @property {import('@ameen/packs').HookModules} hooks
 * @property {Readonly<Record<string, string>>} [tenantIds] the tenant of each pack; `demo-<pack>` otherwise
 * @property {Partial<import('@ameen/kernel').Tenant>} [tenant] changes to every tenant's record
 * @property {import('@ameen/model-gateway').MockScript} [mock] what the offline model answers
 * @property {boolean} [withoutModel]
 * @property {boolean} [withKnowledge] the turns may answer from the documents of the tenant
 * @property {Partial<import('@ameen/agent-runtime').RuntimeOptions>} [runtime]
 * @property {(request: import('@ameen/action-gateway').TransportRequest) => Promise<import('@ameen/action-gateway').TransportReply>} [transport]
 * @property {(storage: import('@ameen/kernel').StoragePort) => import('@ameen/kernel').StoragePort} [wrapStorage] for tests that make the store fail
 * @property {(gateway: import('@ameen/kernel').ActionGatewayPort) => import('@ameen/kernel').ActionGatewayPort} [wrapActions]
 */

/** Everything below the runtime, on one store in memory. @param {WorldOptions} options */
async function modulesOf(options) {
  const clock = createManualClock(WORLD_START);
  const store = new MemoryStore({ clock });
  const storage = options.wrapStorage ? options.wrapStorage(store.storage) : store.storage;
  const signer = createLocalSigner(availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid: 'ledger' }).privateKey));
  const trust = createTrust({ storage: store.storage, signer, clock, checkpointEvery: 100 });
  const identity = createIdentity({ storage: store.storage, platform: store.platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
  const policy = createPolicy({ storage: store.storage, ledger: trust.ledger, identity, clock });
  const keys = DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg));
  const loaded = await createPackLoader({ trust: { keys, developmentKeys: 'accept' }, hooks: options.hooks }).loadAll(options.packsDir, options.packIds);
  const overlays = createOverlays({ storage: store.storage, ledger: trust.ledger, identity, packs: loaded, clock, crypto: cryptoRegistry });
  policy.approvals.register(overlays.changeKind);
  const packs = createPackRegistry({ packs: loaded, installed: async () => currentTenant().packIds, overlays });
  const outbound = createOutbound({ transport: options.transport ?? (async () => { throw new Error('nothing is sent anywhere'); }), resolver: async () => [{ address: '93.184.215.14', family: 4 }] });
  const gateway = createActionGateway({ storage: store.storage, ledger: trust.ledger, policy: policy.engine, packs, identity, clock, hooks: packs.hooks, fixtures: packs.fixtures, connectors: { outbound }, secrets: { resolve: async () => new SecretValue('unused') }, erasures: trust.erasures });
  for (const kind of gateway.changeKinds) policy.approvals.register(kind);
  const models = createModelGateway({ config: offlineGatewayConfig(), storage: store.storage, ledger: trust.ledger, identity, clock, ...(options.mock ? { mock: options.mock } : {}) });
  const knowledge = createKnowledge({ storage: store.storage, model: models.model, ledger: trust.ledger, clock, crypto: cryptoRegistry, wordsOf: synonymsOf(packs), reader: createTextReader() });
  return { clock, store, storage, trust, identity, policy, loaded, overlays, packs, gateway, models, knowledge };
}

/**
 * One demo tenant for each pack, with the pack's rule set in force.
 * @param {WorldOptions} options
 * @param {Awaited<ReturnType<typeof modulesOf>>} modules
 */
async function tenantsOf(options, { store, identity, policy, loaded }) {
  /** @type {Map<string, import('@ameen/kernel').Tenant>} */
  const tenants = new Map();
  for (const pack of loaded) {
    const tenant = demoTenant(options.tenantIds?.[pack.id] ?? `demo-${pack.id}`, pack.id, options.tenant);
    tenants.set(pack.id, tenant);
    const scope = tenantScope(tenant.id);
    await store.platform.tenants.put(platformScope(), tenant);
    for (const [person, roles] of /** @type {const} */ ([['alice', ['engineer', 'risk']], ['bob', ['engineer', 'risk', 'tenant_admin']]])) await identity.roles.assign(scope, { subject: { kind: 'staff', id: person }, roles, by: staff('admin', tenant.id, ['tenant_admin']) });
    const rules = /** @type {import('@ameen/policy').RuleSet | undefined} */ (/** @type {unknown} */ (pack.content.rules));
    if (rules) {
      await policy.ruleSets.store(scope, rules, staff('alice', tenant.id, ['engineer', 'risk']));
      await policy.ruleSets.bootstrap(scope, rules.version, staff('bob', tenant.id, ['risk']));
    }
  }
  return tenants;
}

/** @param {WorldOptions} options */
export async function createRuntimeWorld(options) {
  const modules = await modulesOf(options);
  const { clock, store, storage, trust, identity, policy, loaded, overlays, packs, gateway, models, knowledge } = modules;
  const tenants = await tenantsOf(options, modules);
  const actions = options.wrapActions ? options.wrapActions(gateway) : gateway;
  /** @param {Partial<import('@ameen/agent-runtime').RuntimeOptions>} [changes] a further node on the same store */
  const node = (changes = {}) => createAgentRuntime({
    storage, ledger: trust.ledger, packs, actions, clock, erasures: trust.erasures, wait: async (ms) => clock.advance(ms), platformMode: () => 'normal', timeZone: () => 'Asia/Dubai', ...(options.withoutModel ? {} : { model: models.model }), ...(options.withKnowledge ? { knowledge } : {}),
    tenant: async (scope) => [...tenants.values()].find(({ id }) => id === scope.tenantId), ...options.runtime, ...changes,
  });
  return {
    clock, store, storage, trust, identity, policy, packs, loaded, overlays, gateway, models, knowledge, tenants, node, runtime: node(),
    /** @param {string} packId */
    tenant: (packId) => /** @type {import('@ameen/kernel').Tenant} */ (tenants.get(packId)),
    /** @param {string} packId */
    scope: (packId) => tenantScope(/** @type {import('@ameen/kernel').Tenant} */ (tenants.get(packId)).id),
    /** @template T @param {string} packId @param {() => Promise<T>} fn @returns {Promise<T>} */
    as: (packId, fn) => withTenant(/** @type {import('@ameen/kernel').Tenant} */ (tenants.get(packId)), fn),
    /**
     * Connects the tenant of a pack to a system by the pack's first connection template, with every binding of it approved by two people.
     * @param {string} packId
     */
    async connectTemplate(packId) {
      const tenant = /** @type {import('@ameen/kernel').Tenant} */ (tenants.get(packId));
      const scope = tenantScope(tenant.id);
      const [connection] = loaded.find((pack) => pack.id === packId)?.content.connections ?? [];
      if (!connection) throw new Error(`the pack ${packId} has no connection template`);
      const [alice, bob] = [staff('alice', tenant.id, ['engineer', 'risk']), staff('bob', tenant.id, ['engineer', 'risk', 'tenant_admin'])];
      /** @param {string} kind @param {import('@ameen/kernel').JsonObject} payload */
      const approve = (kind, payload) => withTenant(tenant, async () => {
        const change = await policy.approvals.submit(scope, { kind, payload, reason: 'connect', maker: alice });
        await policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
        await policy.approvals.apply(scope, change.id, { by: alice });
      });
      /** @type {import('@ameen/kernel').ConnectorDef} */
      const connector = { id: connection.id, kind: connection.kind, displayName: connection.id, region: 'local', location: 'https://system.example/api', readOnly: false, enabled: true, settings: { operations: connection.operations } };
      await approve(CONNECTOR_KIND, (await withTenant(tenant, () => gateway.connectors.propose(scope, connector, alice))).payload);
      for (const { actionId, operation, argumentMapping, resultMapping, resultMasking } of connection.bindings) {
        const binding = /** @type {import('@ameen/kernel').ActionBinding} */ (/** @type {unknown} */ ({ actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: connection.id, operation }, argumentMapping, resultMapping, approval: { state: 'pending' }, secrets: {}, ...(resultMasking ? { settings: { resultMasking } } : {}) }));
        await approve(BINDING_KIND, (await withTenant(tenant, () => gateway.bindings.propose(scope, binding, alice))).payload);
      }
    },
    close: () => store.platform.close(platformScope()),
  };
}
