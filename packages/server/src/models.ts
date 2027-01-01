/** The models of a deployment: the gateway to them, which of them are in service, and where a new one is examined. */
import { readFile } from 'node:fs/promises';
import { createModelLifecycle, type Examine, type ModelLifecycle, type PackIdentity } from '@ameen/evals';
import type { Identity } from '@ameen/identity';
import { createIdGenerator, cryptoRegistry, currentTenant, platformScope, tenantScope, withTenant, type ActionDef, type PlatformConfig, type Tenant } from '@ameen/kernel';
import { createModelGateway, fingerprintOf, loadGatewayConfig, offlineGatewayConfig, type Fetcher, type GatewayConfig, type ModelGateway, type Secrets } from '@ameen/model-gateway';
import { createPackRegistry, createShelf, type LoadedPack } from '@ameen/packs';
import type { StoreAdapter } from '@ameen/store';
import type { LedgerSigner, Trust } from '@ameen/trust';
import { createExaminer, engineDigest, packIdentity } from './examination.js';
import { errorFields } from './log.js';
import type { ModulesInput } from './modules.js';
import { reservedScope } from './platform-log.js';
import { checkRoutes } from './preflight.js';

export interface ModelParts {
  readonly store: StoreAdapter;
  readonly trust: Trust;
  readonly identity: Identity;
  readonly secrets: Secrets;
  readonly signer: LedgerSigner;
  readonly packs: readonly LoadedPack[];
  readonly fetcher: Fetcher;
}

/** Every chat route as the inventory knows it. Embeddings are not brought in this way: a model for them is changed with the documents. */
const routesOf = (config: GatewayConfig) => config.routes.flatMap(({ id, use, provider, model }) => {
  const fingerprint = use === 'chat' ? fingerprintOf(config, id, cryptoRegistry) : undefined;
  return fingerprint === undefined ? [] : [{ route: id, provider, model, fingerprint }];
});

/** Which of the loaded packs serve a tenant. One that is not loaded is left out, and the tenant is then in no trial. */
function packsServed(packs: readonly LoadedPack[]): (tenant: Tenant) => readonly PackIdentity[] {
  const shelf = createShelf(packs);
  return ({ packIds }) => packIds.flatMap((reference) => ((pack) => (pack ? [packIdentity(pack)] : []))(shelf.find(reference)));
}

/** The actions of a tenant's packs as they were signed: no overlay is looked at. */
function signedActions(packs: readonly LoadedPack[]): (tenant: Tenant, id: string) => Promise<ActionDef | undefined> {
  const shipped = createPackRegistry({ packs, installed: async () => currentTenant().packIds });
  return (tenant, id) => withTenant(tenant, () => shipped.action(tenantScope(tenant.id), id));
}

/** Nothing outlives a store in memory, and the offline model is no model: neither can bring one back that was taken out of service. */
const firstStartOf = ({ model, store }: PlatformConfig): 'adopt' | 'empty' | 'refuse' => (model.firstStart !== 'ask' ? model.firstStart : store.kind === 'memory' || model.provider === 'mock' ? 'adopt' : 'refuse');

export async function servedTenants({ platform }: { readonly platform: Pick<StoreAdapter['platform'], 'tenants'> }): Promise<readonly Tenant[]> {
  const found: Tenant[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    // A trial is somebody who looks around: nothing of a new model is judged by that.
    found.push(...page.items.filter(({ status, trial }) => status === 'active' && !trial));
    if (page.cursor === undefined) return found;
    cursor = page.cursor;
  }
}

function lifecycleOf({ clock, log, config }: ModulesInput, { store, trust, signer, packs }: ModelParts, routes: GatewayConfig): ModelLifecycle {
  return createModelLifecycle({
    storage: store.storage, scope: reservedScope(platformScope()), ledger: trust.ledger, signer, crypto: cryptoRegistry, clock, ids: createIdGenerator({ clock }), routes: routesOf(routes), settings: routes.rollout, engine: engineDigest(),
    packs: packs.map(packIdentity), packsOf: packsServed(packs), signedAction: signedActions(packs), tenants: () => servedTenants(store), firstStart: firstStartOf(config),
    onEvent: ({ type, route, error }) => {
      const about = { ...(route === undefined ? {} : { route }), ...(error === undefined ? {} : errorFields(error)) };
      if (type === 'not_in_service') log('warn', 'models.route.not_in_service', { ...about, hint: 'a route serves once its model was examined and promoted: /platform/models' });
      else if (type === 'standing') log('warn', 'models.trial.standing', { ...about, hint: 'in the same stage for a week, and no other model can be brought in: see what it still wants for at /platform/models, lower rollout.minTenants where few tenants have traffic, or take it back' });
      else if (type === 'resting') log('error', 'models.trial.resting', { ...about, hint: 'the trial reaches nobody until its offline report holds again; with a temporary signing key it never will: set SIGNING_KEY_REF, take the model back and examine it again' });
      else log('error', type === 'rolled_back' ? 'models.canary.rolled_back' : 'models.sample.failed', about);
    },
  });
}

export async function modelsOf(input: ModulesInput, parts: ModelParts): Promise<{ readonly models: ModelGateway; readonly modelLife: ModelLifecycle; readonly examine: Examine }> {
  const { config, clock } = input;
  const { routesPath } = config.model;
  const routes = routesPath === undefined ? offlineGatewayConfig(config.region) : loadGatewayConfig(JSON.parse(await readFile(routesPath, 'utf8')) as unknown, { secretSchemes: config.secrets.schemes });
  checkRoutes(config, routes);
  const way = { secrets: parts.secrets, ...(routesPath === undefined ? {} : { fetcher: input.fetcher ?? parts.fetcher }) };
  const modelLife = lifecycleOf(input, parts, routes);
  await modelLife.open();
  const models = createModelGateway({ config: routes, storage: parts.store.storage, ledger: parts.trust.ledger, identity: parts.identity, clock, rollout: modelLife.rollout, telemetry: input.telemetry.port, ...way });
  return { models, modelLife, examine: createExaminer({ packs: parts.packs, config: routes, ...way }) };
}
