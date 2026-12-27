/** Nodes of a deployment as the life of a model meets them: the real store, gateway and ledger, and two routes to models that are answered here. */
import assert from 'node:assert/strict';
import { createModelLifecycle, type Examine, type ModelEntry, type ModelLifecycle, type ModelLifecycleOptions, type PackIdentity, type PackOutcome } from '@ameen/evals';
import { createIdentity } from '@ameen/identity';
import { SecretValue, createIdGenerator, cryptoRegistry, platformScope, tenantScope, withTenant, type ManualClock, type Tenant, type TenantId, type TurnTrace } from '@ameen/kernel';
import { createModelGateway, fingerprintOf, loadGatewayConfig, type Fetcher, type GatewayConfig, type ModelGateway } from '@ameen/model-gateway';
import type { StoreAdapter } from '@ameen/store';
import { createLocalSigner, createTrust, type LedgerSigner, type Trust } from '@ameen/trust';
import { RESERVED_TENANT, createPlatformLog, reservedScope } from '../src/platform-log.js';

export const START = Date.parse('2026-12-27T08:00:00.000Z');
export const SHOP = 'demo-shop';
export const PACK: PackIdentity = { id: 'generic', version: '1.0.0', digest: 'sha-256:one' };
export const step = { by: { kind: 'staff', id: 'operator-one' }, reason: 'a better price' } as const;
export const tenant: Tenant = { id: SHOP as TenantId, displayName: SHOP, mode: 'demo', status: 'active', residency: { restrict: false, home: 'home-1', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: ['generic'], privacy: { anonymiseModelInput: true }, createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString() };

export const configOf = (model = 'next-model', routes: readonly object[] = []): GatewayConfig => loadGatewayConfig({
  providers: { near: { kind: 'openai-compatible', endpoint: 'https://near.example', region: 'home-1', credentialRef: 'env:KEY' }, far: { kind: 'openai-compatible', endpoint: 'https://far.example', region: 'home-1', credentialRef: 'env:KEY' } },
  routes: [{ id: 'now', provider: 'near', model: 'now-model', tier: 'a' }, { id: 'next', provider: 'far', model, tier: 'a' }, ...routes],
  tasks: { classify: ['a'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  rollout: { shadow: { share: 1, minSamples: 20 }, canary: { share: 0.4, minSamples: 20 } },
});
export const only = (config: GatewayConfig, id: string): GatewayConfig => ({ ...config, routes: config.routes.filter((route) => route.id === id) });
export const outcome = (pack: PackIdentity, problems: readonly string[] = []): PackOutcome => ({ pack, passed: problems.length === 0, problems, sets: [] });
export const passes: Examine = async () => [outcome(PACK)];
export const signerOf = (kid = 'ledger-2026'): LedgerSigner => createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid }).privateKey]);

export interface Node {
  readonly life: ModelLifecycle;
  readonly gateway: ModelGateway;
  readonly trust: Trust;
  readonly events: string[];
  readonly store: StoreAdapter;
}
export interface Shape {
  readonly clock: ManualClock;
  readonly signer: LedgerSigner;
  readonly config?: GatewayConfig;
  readonly fetcher?: Fetcher;
  readonly over?: { readonly [Name in keyof ModelLifecycleOptions]?: NonNullable<ModelLifecycleOptions[Name]> };
}
export const answers: Fetcher = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'yes' }, finish_reason: 'stop' }], usage: { prompt_tokens: 6, completion_tokens: 4 } }));

export function nodeOn(store: StoreAdapter, { clock, signer, config = configOf(), fetcher = answers, over = {} }: Shape): Node {
  const { storage, platform } = store;
  const trust = createTrust({ storage, signer, clock, platformLog: createPlatformLog(storage), platformTenant: RESERVED_TENANT });
  const events: string[] = [];
  const identityOf = (id: string) => ({ route: id, provider: 'p', model: config.routes.find((route) => route.id === id)?.model ?? '', fingerprint: fingerprintOf(config, id, cryptoRegistry) ?? '' });
  const life = createModelLifecycle({
    storage, scope: reservedScope(platformScope()), ledger: trust.ledger, signer, crypto: cryptoRegistry, clock, ids: createIdGenerator({ clock }), routes: config.routes.map(({ id }) => identityOf(id)),
    settings: config.rollout, engine: 'sha-256:engine', packs: [PACK], packsOf: () => [PACK], signedAction: async () => undefined, tenants: async () => [tenant], firstStart: 'adopt', onEvent: ({ type, route }) => void events.push(route === undefined ? type : `${type} ${route}`), ...over,
  });
  const identity = createIdentity({ storage, platform, ledger: trust.ledger, clock, crypto: cryptoRegistry });
  const gateway = createModelGateway({ config, storage, ledger: trust.ledger, identity, secrets: { resolve: async () => new SecretValue('k') }, fetcher, clock, rollout: life.rollout });
  return { life, gateway, trust, events, store };
}

/** Asks as a conversation does, and says which route answered. */
export async function ask({ gateway }: Node, key: string, startedAt: number, who: Tenant = tenant): Promise<string> {
  const response = await withTenant(who, () => gateway.model.generate(tenantScope(who.id), { task: 'classify', messages: [{ role: 'user', content: 'Hello' }], maxOutputTokens: 10, session: { key, startedAt } }));
  return response.route.modelRef;
}
export const settle = async (nodes: readonly Node[]): Promise<void> => {
  for (const { gateway, life } of nodes) {
    await gateway.settled();
    await life.settled();
  }
};
export const offline = (entry: ModelEntry): string => entry.reports.find(({ kind }) => kind === 'offline')?.id ?? '';

/** A world with the present model in service, and the next one configured afterwards. */
export async function withNext(store: StoreAdapter, shape: Shape): Promise<Node> {
  await nodeOn(store, { ...shape, config: only(shape.config ?? configOf(), 'now') }).life.open();
  const node = nodeOn(store, shape);
  await node.life.open();
  return node;
}
export async function checked(node: Node): Promise<ModelEntry> {
  const named = await node.life.register('next', 'now', step);
  return node.life.check(named.id, passes, step);
}
export async function inCanary(node: Node, clock: ManualClock): Promise<ModelEntry> {
  const entry = await checked(node);
  await node.life.advance(entry.id, 'shadow', offline(entry), step);
  for (let i = 0; i < 20; i += 1) {
    assert.equal(await ask(node, `before-${i}`, clock.now()), 'now');
    await settle([node]);
  }
  clock.advance(1000);
  return node.life.advance(entry.id, 'canary', offline(entry), step);
}

/** What became of a turn: its requests ended so, and so many calls were made for it. */
export const traceOf = (outcome: string, modelCalls = 1): TurnTrace => ({ turnId: 't', status: 'answered', strategy: 'routed', strategyLevel: 'L1', routes: [{ decidedBy: 'none', outcome }], modelCalls, grounding: 'template', resumed: 0 }) as unknown as TurnTrace;
/** One whole turn of a conversation: a call, and what the engine then notes. */
export async function turn(node: Node, key: string, startedAt: number, who: Tenant = tenant, outcomeOf: (route: string) => string = () => 'performed'): Promise<string> {
  const route = await ask(node, key, startedAt, who);
  node.life.noteTurn(who, { session: { key, startedAt }, trace: traceOf(outcomeOf(route)) });
  return route;
}
