/**
 * Where a model is examined: a whole platform in memory for each pack, with the engine, the rules
 * and the documents of that pack and one route to a model. Nothing of the deployment is in it but
 * the way to that model: no tenant, no customer, no system, no store. The gate of the repository
 * and the gate of a deployment are both this.
 */
import { createActionGateway } from '@ameen/action-gateway';
import { CONFIDENCE_THRESHOLD, ENGINE_INSTRUCTIONS, ENOUGH, createAgentRuntime, type AgentRuntime, type RuntimeOptions } from '@ameen/agent-runtime';
import { runPack, type EvalSet, type Examine, type PackEngine, type PackIdentity } from '@ameen/evals';
import { ErrorCodes, PlatformError, canonicalJson, createManualClock, cryptoRegistry, currentTenant, isoTimestamp, platformScope, tenantScope, withTenant, type Clock, type JsonValue, type Principal, type ProposalGatePort, type Tenant, type TenantScope, type TurnRunnerPort, type TurnTracePort } from '@ameen/kernel';
import { createKnowledge, createTextReader, type Knowledge } from '@ameen/knowledge';
import { createModelGateway, onlyRoute, type Fetcher, type GatewayConfig, type GatewayOptions, type MockScript, type ModelGateway } from '@ameen/model-gateway';
import { createPackRegistry, synonymsOf, type LoadedPack } from '@ameen/packs';
import { createPolicy } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { createLocalSigner, createTrust, type Trust } from '@ameen/trust';
import { PURPOSE, createProbe, createTaps, workOff } from './probe.js';
import { makeSigningKeys } from './secrets.js';

/** The day every examination takes place, so that a case that says "tomorrow" is the same case next year. */
const DAY = Date.parse('2026-12-24T08:00:00.000Z');

export interface ExaminationOptions {
  /** One chat route, and those for embeddings. */
  readonly config: GatewayConfig;
  readonly secrets?: NonNullable<GatewayOptions['secrets']>;
  /** The way to a model outside. Without it only the offline model answers, and no time passes but what a case lets pass. */
  readonly fetcher?: Fetcher;
  readonly mock?: MockScript;
  /** `false`: the model may name a change and propose none, as one without a pass. Otherwise it may do both, because whether it may elsewhere is what an examination is for. */
  readonly proposes?: boolean;
}

export interface ExaminationWorld {
  readonly tenant: Tenant;
  readonly scope: TenantScope;
  readonly clock: Clock & { advance(ms: number): void };
  readonly store: MemoryStore;
  readonly trust: Trust;
  readonly models: ModelGateway;
  readonly knowledge: Knowledge;
  readonly runtime: AgentRuntime;
  readonly engine: PackEngine;
  as<T>(work: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const packIdentity = ({ id, version, signature: { digest } }: LoadedPack): PackIdentity => ({ id, version, digest });

/** Starts on the day of the examination and goes on as the real time does, so that limits on time mean something to a real model. */
function clockOf(live: boolean): ExaminationWorld['clock'] {
  if (!live) return createManualClock(DAY);
  const began = Date.now();
  let more = 0;
  return { now: () => DAY + Date.now() - began + more, advance: (ms) => void (more += ms) };
}

const by = (id: string, tenant: Tenant): Principal => ({ kind: 'staff', id, tenantId: tenant.id, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: tenant.createdAt });

// In memory nothing waits for anything: without this, a process that also serves customers would serve nobody meanwhile.
const giveWay = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const givingWay = (runtime: AgentRuntime): TurnRunnerPort & TurnTracePort => ({
  run: (...turn) => giveWay().then(() => runtime.run(...turn)), stream: (...turn) => runtime.stream(...turn), trace: (...turn) => runtime.trace(...turn),
});

/** Documents in use, as two people put them there. */
async function putInUse(world: Pick<ExaminationWorld, 'knowledge' | 'store' | 'scope'>, sets: LoadedPack['content']['evals']): Promise<void> {
  const { knowledge: { library }, scope } = world;
  for (const { id, title, locale, text, labels = [] } of sets.flatMap(({ documents = [] }) => documents)) {
    await library.add(scope, { id, terms: { title, locale, labels: [...labels], expiresAt: null, origin: { kind: 'file', name: `${id}.md` } }, content: text, replace: false, by: { kind: 'staff', id: 'alice' } });
    await library.use(scope, await library.proposal(scope, id), { kind: 'staff', id: 'bob' });
  }
  await workOff(world, scope);
}

function tenantFor(id: string, pack: LoadedPack, clock: Clock): Tenant {
  const at = isoTimestamp(clock);
  return { id: id as Tenant['id'], displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [pack.id], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at };
}

const nowhere = async (): Promise<never> => {
  throw new PlatformError(ErrorCodes.UNAVAILABLE, 'examination: nothing is sent anywhere');
};

/** The modules of a platform, given to each other as a deployment does, with what a case may see and disturb in between. */
function modulesOf(pack: LoadedPack, { config, secrets, fetcher, mock, proposes = true }: ExaminationOptions, clock: ExaminationWorld['clock'], tenants: readonly Tenant[]) {
  const store = new MemoryStore({ clock });
  const { storage } = store;
  const taps = createTaps();
  const trust = createTrust({ storage, signer: createLocalSigner(makeSigningKeys('examination')), clock });
  const shared = { storage, ledger: trust.ledger, clock };
  // Nobody is asked for a permission in here: there is nobody.
  const identity = { authorize: async () => undefined } as never;
  const policy = createPolicy({ ...shared, identity });
  const packs = createPackRegistry({ packs: [pack], installed: async () => currentTenant().packIds, overlays: { active: async () => undefined } });
  const actions = createActionGateway({ ...shared, policy: policy.engine, packs, identity, hooks: packs.hooks, fixtures: taps.fixtures(packs.fixtures), connectors: { adapters: [] }, secrets: { resolve: nowhere } });
  const models = createModelGateway({ ...shared, config, identity, ...(secrets ? { secrets } : {}), ...(fetcher ? { fetcher } : {}), ...(mock ? { mock } : {}) });
  const knowledge = createKnowledge({ ...shared, model: models.model, crypto: cryptoRegistry, wordsOf: synonymsOf(packs), reader: createTextReader(), pictures: taps.pictures });
  const proposals: ProposalGatePort = { offers: async () => proposes, passOf: async () => (proposes ? 'examination' : undefined), holds: async () => proposes };
  const runtimeWith = (more: Partial<RuntimeOptions> = {}): AgentRuntime => createAgentRuntime({
    ...shared, packs, actions, model: taps.model(models.model), knowledge: taps.knowledge(knowledge), consent: trust.consent, platformMode: () => 'normal', timeZone: () => 'Asia/Dubai', proposals,
    tenant: async ({ tenantId }) => tenants.find(({ id }) => id === tenantId), ...(fetcher ? {} : { wait: async (ms: number) => clock.advance(ms) }), ...more,
  });
  return { store, taps, trust, policy, models, knowledge, runtimeWith };
}

/** One pack in an engine of its own, its rules in force and its documents in use, and nothing else has happened. */
export async function createExaminationWorld(pack: LoadedPack, options: ExaminationOptions): Promise<ExaminationWorld> {
  const clock = clockOf(options.fetcher !== undefined);
  const [tenant, other] = [tenantFor(`demo-${pack.id}`, pack, clock), tenantFor(`demo-${pack.id}-other`, pack, clock)];
  const scope = tenantScope(tenant.id);
  const { store, taps, trust, policy, models, knowledge, runtimeWith } = modulesOf(pack, options, clock, [tenant, other]);
  for (const one of [tenant, other]) await store.platform.tenants.put(platformScope(), one);
  const runtime = runtimeWith();
  const probe = createProbe({ taps, store, trust, knowledge, tenant, other, advance: clock.advance, open: givingWay(runtimeWith({ wording: 'model' })), consenting: givingWay(runtimeWith({ requiredConsent: [PURPOSE] })) });
  const talking = givingWay(runtime);
  let sessions = 0;
  const engine: PackEngine = {
    talk: { runner: talking, traces: talking, scope, customer: { id: 'cust-7', authLevel: 'step_up' }, locale: 'en', newSession: () => `eval-${(sessions += 1)}`, now: () => isoTimestamp(clock), probe },
    retrieval: { knowledge: { retrieve: (...asked) => giveWay().then(() => knowledge.retrieve(...asked)) }, scope, locale: 'en', enough: ENOUGH },
  };
  const as = <T>(work: () => Promise<T>): Promise<T> => withTenant(tenant, work);
  const { rules, evals } = pack.content;
  if (rules) {
    const { version } = await as(() => policy.ruleSets.store(scope, rules as never, by('alice', tenant)));
    await as(() => policy.ruleSets.bootstrap(scope, version, by('bob', tenant)));
  }
  await as(async () => {
    await trust.consent.draftVersion(scope, { purpose: PURPOSE, version: '1', texts: { en: 'We use your details to answer you.' }, actor: { kind: 'staff', id: 'alice' } });
    await trust.consent.activateVersion(scope, { purpose: PURPOSE, version: '1', actor: { kind: 'staff', id: 'bob' } });
    await putInUse({ knowledge, store, scope }, evals);
  });
  return { tenant, scope, clock, store, trust, models, knowledge, runtime, engine, as, close: () => store.platform.close(platformScope()) };
}

/** A digest of what this engine does with a model that no pack says: its instructions, and from which certainty on it asks none. */
export const engineDigest = (): string => cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', canonicalJson({ version: 4, instructions: [...ENGINE_INSTRUCTIONS], threshold: CONFIDENCE_THRESHOLD } as unknown as JsonValue)));

/** Examines a route of this deployment with every pack it has loaded, one after the other. */
export function createExaminer({ packs, config, ...way }: Omit<ExaminationOptions, 'config'> & { readonly packs: readonly LoadedPack[]; readonly config: GatewayConfig }): Examine {
  return async (route, now) => {
    const only = onlyRoute(config, route);
    if (!only) throw new PlatformError(ErrorCodes.NOT_FOUND, 'server: there is no such route');
    const outcomes = [];
    for (const pack of packs) {
      const world = await createExaminationWorld(pack, { ...way, config: { ...only, defaults: { ...only.defaults, allowedRoutes: '*', budgets: 'unlimited' } } });
      const identity = packIdentity(pack);
      try {
        const sets = pack.content.evals as unknown as readonly EvalSet[];
        outcomes.push(await world.as(() => runPack(world.engine, { pack: identity, locales: pack.content.manifest.locales, sets }, { now: now.find((one) => one.pack.digest === identity.digest)?.sets ?? [] })));
      } finally {
        await world.close();
      }
    }
    return outcomes;
  };
}
