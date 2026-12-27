/**
 * The operator's configuration of the gateway: providers, routes and limits. This is the only place
 * that names a model, an address or a price. Credentials are references.
 */
import { MODEL_TASK_CLASSES, canonicalJson, isSecretRef, type CryptoRegistry, type JsonValue, type ModelTaskClass, type RegionTag, type SecretRef } from '@ameen/kernel';
import { PRICE_TEXT, type Price } from '../money.js';
import { destinationProblem } from '../outbound/guard.js';
import { EFFORT_FIELDS, MAX_TOKENS_FIELDS, type EffortField, type MaxTokensField } from '../providers/types.js';
import { NAME, NAME_TEXT, Reader } from './reader.js';
import { readRollout, type RolloutSettings } from './rollout.js';
import { readSettings, type TenantModelSettings } from './settings.js';

export const PROVIDER_KINDS = Object.freeze(['mock', 'openai-compatible', 'azure-openai', 'anthropic', 'google'] as const);
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export interface ProviderConfig {
  readonly kind: ProviderKind;
  /** Where the provider processes data. Without it no tenant that restricts residency can use the provider. */
  readonly region?: RegionTag;
  readonly endpoint?: string;
  readonly allowHttp: boolean;
  /** `none` has to be said for a server that takes requests without a credential. */
  readonly credentialRef?: SecretRef | 'none';
  readonly bearer: boolean;
  readonly apiVersion?: string;
  readonly maxTokensField: MaxTokensField;
  readonly streamUsage: boolean;
}

/** What the model behind a route takes. A call that needs more is not sent there. */
export interface RouteFeatures {
  readonly tools: boolean;
  readonly forcedTools: boolean;
  readonly schema: 'strict' | 'json' | 'none';
  /** `false`: a temperature is left out of the call. */
  readonly temperature: boolean;
  /** A higher temperature is lowered to this. */
  readonly maxTemperature: number;
  /** 0 for a model that takes no stop texts. */
  readonly maxStops: number;
  /** Whether an answer can be given a form while tools are offered. */
  readonly outputWithTools: boolean;
  /** How much the model is to think, in its provider's own word. Not sent when absent: the provider's default then holds, and thinking counts as output. */
  readonly effort?: string;
  /** Chat-completions format: `reasoning_effort` when absent. */
  readonly effortField?: EffortField;
  /** Chat-completions format: in place of what the provider's entry says. */
  readonly maxTokensField?: MaxTokensField;
}

/** What each family is known to take, on the careful side where that differs between its models. */
const FAMILY: Readonly<Record<ProviderKind, Pick<RouteFeatures, 'maxTemperature' | 'maxStops' | 'outputWithTools'>>> = Object.freeze({
  mock: { maxTemperature: 2, maxStops: 8, outputWithTools: true },
  'openai-compatible': { maxTemperature: 2, maxStops: 4, outputWithTools: true },
  'azure-openai': { maxTemperature: 2, maxStops: 4, outputWithTools: true },
  anthropic: { maxTemperature: 1, maxStops: 4, outputWithTools: true },
  google: { maxTemperature: 2, maxStops: 5, outputWithTools: false },
});

export interface RouteConfig {
  readonly id: string;
  readonly provider: string;
  readonly use: 'chat' | 'embedding';
  readonly model: string;
  readonly tier: string;
  /** Overrides the provider's region, for a model that is served elsewhere. */
  readonly region?: RegionTag;
  readonly price?: Price;
  readonly maxOutputTokens: number;
  readonly features: RouteFeatures;
}

export interface GatewayLimits {
  /** Attempts on one route before the next is tried. */
  readonly attempts: number;
  readonly backoffMs: number;
  /** A provider that asks for a longer pause than this is left for the next route. */
  readonly maxBackoffMs: number;
  readonly attemptTimeoutMs: number;
  /** All attempts of one call together. A request can ask for less, never for more. */
  readonly callTimeoutMs: number;
  readonly idleTimeoutMs: number;
  readonly maxRequestBytes: number;
  readonly maxOutputTokens: number;
  readonly maxOutputBytes: number;
}

export interface CacheConfig {
  readonly ttlMs: number;
  readonly tasks: readonly ModelTaskClass[];
}

export const ROUTED_TASKS = Object.freeze([...MODEL_TASK_CLASSES, 'embed'] as const);
export type RoutedTask = (typeof ROUTED_TASKS)[number];

export interface GatewayConfig {
  readonly currency: { readonly code: string; readonly minorDigits: number };
  readonly providers: Readonly<Record<string, ProviderConfig>>;
  readonly routes: readonly RouteConfig[];
  /** The tiers a kind of task may use, the preferred first. A task that is not listed is refused. */
  readonly tasks: Readonly<Partial<Record<RoutedTask, readonly string[]>>>;
  readonly limits: GatewayLimits;
  readonly cache?: CacheConfig;
  /** How a new model is brought into service. */
  readonly rollout: RolloutSettings;
  /** What a tenant may use: what holds when it has no settings of its own, and the most its own can give it. */
  readonly defaults: TenantModelSettings;
  /** The same for single tenants, by their id, in place of `defaults`. */
  readonly tenants: Readonly<Record<string, TenantModelSettings>>;
}

const REGION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;

function readProvider(reader: Reader, schemes: readonly string[]): ProviderConfig {
  reader.only('kind', 'region', 'endpoint', 'allowHttp', 'credentialRef', 'auth', 'apiVersion', 'maxTokensField', 'streamUsage');
  const kind = reader.oneOf('kind', PROVIDER_KINDS);
  const region = reader.optionalText('region', REGION, 'a region tag');
  const allowHttp = reader.flag('allowHttp', false);
  const common = {
    kind, allowHttp, ...(region === undefined ? {} : { region }),
    bearer: reader.oneOf('auth', ['bearer', 'key'], kind === 'openai-compatible' ? 'bearer' : 'key') === 'bearer',
    maxTokensField: reader.oneOf('maxTokensField', MAX_TOKENS_FIELDS, 'max_tokens'),
    streamUsage: reader.flag('streamUsage', true),
  } as const;
  if (kind === 'mock') return common;
  const endpoint = reader.text('endpoint', /^https?:\/\/\S+$/, 'an https URL').replace(/\/+$/, '');
  const problem = endpoint === '' ? undefined : destinationProblem({ url: endpoint, allowHttp });
  if (problem) reader.problem('endpoint', problem);
  const ref = reader.raw('credentialRef');
  if (ref !== 'none' && !isSecretRef(ref, schemes)) reader.problem('credentialRef', 'must be a secret reference, or "none"');
  const versioned = kind === 'azure-openai' || kind === 'anthropic';
  if (!versioned && reader.has('apiVersion')) reader.problem('apiVersion', 'is not used by this kind of provider');
  return { ...common, endpoint, credentialRef: ref as SecretRef | 'none', ...(versioned ? { apiVersion: reader.text('apiVersion', /^[A-Za-z0-9.-]{1,40}$/, 'the version of the interface to use') } : {}) };
}

function readPrice(reader: Reader): Price {
  reader.only('input', 'output', 'cachedInput');
  const expected = 'a price per million tokens as decimal text with up to 6 places';
  const cachedInput = reader.optionalText('cachedInput', PRICE_TEXT, expected);
  return { input: reader.text('input', PRICE_TEXT, expected), output: reader.text('output', PRICE_TEXT, expected), ...(cachedInput === undefined ? {} : { cachedInput }) };
}

const CHAT_COMPLETIONS: readonly ProviderKind[] = ['openai-compatible', 'azure-openai'];

/** What only some families can be told. Absent where it is not said, so that a route of before stays the model it was. */
function readThinking(reader: Reader, kind: ProviderKind): Pick<RouteFeatures, 'effort' | 'effortField' | 'maxTokensField'> {
  const chat = CHAT_COMPLETIONS.includes(kind);
  for (const [key, taken] of [['effort', chat || kind === 'anthropic'], ['effortField', chat], ['maxTokensField', chat]] as const) if (!taken && reader.has(key)) reader.problem(key, 'is not used by this kind of provider');
  const effort = reader.optionalText('effort', /^[a-z]{1,16}$/, 'a word such as low');
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(reader.has('effortField') ? { effortField: reader.oneOf('effortField', EFFORT_FIELDS) } : {}),
    ...(reader.has('maxTokensField') ? { maxTokensField: reader.oneOf('maxTokensField', MAX_TOKENS_FIELDS) } : {}),
  };
}

function readFeatures(reader: Reader, kind: ProviderKind): RouteFeatures {
  const family = FAMILY[kind];
  reader.only('tools', 'forcedTools', 'schema', 'temperature', 'maxTemperature', 'maxStops', 'outputWithTools', 'effort', 'effortField', 'maxTokensField');
  return {
    tools: reader.flag('tools', true),
    forcedTools: reader.flag('forcedTools', true),
    schema: reader.oneOf('schema', ['strict', 'json', 'none'], 'strict'),
    temperature: reader.flag('temperature', true),
    maxTemperature: reader.number('maxTemperature', 0, 2, family.maxTemperature),
    maxStops: reader.integer('maxStops', 0, 8, family.maxStops),
    outputWithTools: reader.flag('outputWithTools', family.outputWithTools),
    ...readThinking(reader, kind),
  };
}

function readRoute(reader: Reader, providers: Readonly<Record<string, ProviderConfig>>): RouteConfig {
  reader.only('id', 'provider', 'use', 'model', 'tier', 'region', 'price', 'maxOutputTokens', 'features');
  const provider = reader.text('provider', NAME, NAME_TEXT);
  if (!Object.hasOwn(providers, provider)) reader.problem('provider', 'names a provider that is not configured');
  const use = reader.oneOf('use', ['chat', 'embedding'], 'chat');
  if (use === 'embedding' && providers[provider]?.kind === 'anthropic') reader.problem('use', 'this kind of provider has no embeddings');
  const region = reader.optionalText('region', REGION, 'a region tag');
  return {
    id: reader.text('id', NAME, NAME_TEXT), provider, use, model: reader.text('model', MODEL, 'the name of a model'), tier: reader.text('tier', NAME, NAME_TEXT),
    ...(region === undefined ? {} : { region }),
    ...(reader.has('price') ? { price: readPrice(reader.below('price')) } : {}),
    maxOutputTokens: reader.integer('maxOutputTokens', 1, 1_000_000, 4096),
    features: readFeatures(reader.has('features') ? reader.below('features') : new Reader({}, '', reader.issues), providers[provider]?.kind ?? 'mock'),
  };
}

function readLimits(reader: Reader): GatewayLimits {
  reader.only('attempts', 'backoffMs', 'maxBackoffMs', 'attemptTimeoutMs', 'callTimeoutMs', 'idleTimeoutMs', 'maxRequestBytes', 'maxOutputTokens', 'maxOutputBytes');
  return {
    attempts: reader.integer('attempts', 1, 5, 2),
    backoffMs: reader.integer('backoffMs', 0, 60_000, 250),
    maxBackoffMs: reader.integer('maxBackoffMs', 0, 60_000, 4000),
    attemptTimeoutMs: reader.integer('attemptTimeoutMs', 100, 600_000, 30_000),
    callTimeoutMs: reader.integer('callTimeoutMs', 100, 600_000, 60_000),
    idleTimeoutMs: reader.integer('idleTimeoutMs', 100, 600_000, 15_000),
    maxRequestBytes: reader.integer('maxRequestBytes', 1024, 16_777_216, 524_288),
    maxOutputTokens: reader.integer('maxOutputTokens', 1, 1_000_000, 2048),
    maxOutputBytes: reader.integer('maxOutputBytes', 1, 16_777_216, 65_536),
  };
}

function readTasks(reader: Reader, routes: readonly RouteConfig[]): GatewayConfig['tasks'] {
  reader.only(...ROUTED_TASKS);
  const tiers = new Set(routes.map((route) => route.tier));
  return Object.fromEntries(
    reader.keys().map((task) => {
      const wanted = reader.texts(task, NAME, NAME_TEXT);
      if (wanted.some((tier) => !tiers.has(tier))) reader.problem(task, 'names a tier that no route has');
      return [task, wanted];
    }),
  );
}

function readList(reader: Reader, key: string, read: (item: Reader) => RouteConfig): RouteConfig[] {
  const list = reader.raw(key);
  if (!Array.isArray(list) || list.length === 0 || list.length > 256) {
    reader.problem(key, 'must be a list of 1 to 256 items');
    return [];
  }
  return list.map((item, index) => read(new Reader(item, `${key}[${index}]`, reader.issues)));
}

export interface ConfigOptions {
  /** The schemes a secret reference may use, as in the platform's `secrets.schemes`. */
  readonly secretSchemes?: readonly string[];
}

/** Validates the gateway's configuration and fills in defaults. Throws `validation_failed` with every problem and its path. */
export function loadGatewayConfig(input: unknown, options: ConfigOptions = {}): GatewayConfig {
  const reader = new Reader(input).only('currency', 'providers', 'routes', 'tasks', 'limits', 'cache', 'rollout', 'defaults', 'tenants');
  const currency = reader.has('currency') ? reader.below('currency').only('code', 'minorDigits') : new Reader({ code: 'USD' });
  const listed = reader.below('providers');
  const providers = Object.fromEntries(
    listed.keys().map((id) => {
      if (!NAME.test(id)) listed.problem(id, `must be ${NAME_TEXT}`);
      return [id, readProvider(listed.below(id), options.secretSchemes ?? ['env', 'file'])];
    }),
  );
  const routes = readList(reader, 'routes', (item) => readRoute(item, providers));
  if (new Set(routes.map((route) => route.id)).size !== routes.length) reader.problem('routes', 'each id may be used once');
  const cache = reader.has('cache') ? reader.below('cache').only('ttlMs', 'tasks') : undefined;
  const settingsAt = (parent: Reader, key: string): TenantModelSettings => {
    const settings = readSettings(parent.below(key));
    if (settings.allowedRoutes !== '*' && settings.allowedRoutes.some((id) => !routes.some((route) => route.id === id))) parent.problem(`${key}.allowedRoutes`, 'names a route that is not configured');
    return settings;
  };
  const single = reader.has('tenants') ? reader.below('tenants') : new Reader({}, 'tenants', reader.issues);
  const config: GatewayConfig = {
    currency: { code: currency.text('code', /^[A-Z]{3}$/, 'a currency code of three letters'), minorDigits: currency.integer('minorDigits', 0, 6, 2) },
    providers,
    routes,
    tasks: readTasks(reader.below('tasks'), routes),
    limits: readLimits(reader.has('limits') ? reader.below('limits') : new Reader({}, 'limits', reader.issues)),
    ...(cache ? { cache: { ttlMs: cache.integer('ttlMs', 1000, 86_400_000), tasks: cache.texts('tasks', new RegExp(`^(${MODEL_TASK_CLASSES.join('|')})$`), 'task classes') as ModelTaskClass[] } } : {}),
    rollout: readRollout(reader.belowOrEmpty('rollout')),
    defaults: settingsAt(reader, 'defaults'),
    tenants: Object.fromEntries(single.keys().map((id) => [id, settingsAt(single, id)])),
  };
  reader.settle('model gateway configuration');
  return config;
}

/** The configuration that needs no network and no credential: every task goes to the mock. `region` is where this deployment runs. */
export function offlineGatewayConfig(region?: RegionTag): GatewayConfig {
  return loadGatewayConfig({
    providers: { mock: { kind: 'mock', ...(region === undefined ? {} : { region }) } },
    routes: [
      { id: 'mock', provider: 'mock', model: 'mock', tier: 'small', price: { input: '0', output: '0' } },
      { id: 'mock-embedding', provider: 'mock', use: 'embedding', model: 'mock-embedding', tier: 'small', price: { input: '0', output: '0' } },
    ],
    tasks: Object.fromEntries(ROUTED_TASKS.map((task) => [task, ['small']])),
    defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  });
}

/**
 * What a model is for whoever examined it: where it is asked, by which name, with which abilities,
 * under which route. A result is about this and about nothing else: after any change of it, it is
 * another model. Not in it is what changes no answer: the credential, the price, and which tasks
 * the route has, because every task is examined.
 */
export function fingerprintOf(config: GatewayConfig, routeId: string, crypto: Pick<CryptoRegistry, 'hash' | 'formatDigest'>): string | undefined {
  const route = config.routes.find(({ id }) => id === routeId);
  const provider = route && config.providers[route.provider];
  if (!route || !provider) return undefined;
  const { credentialRef: _credential, ...where } = provider;
  const { price: _price, tier: _tier, ...what } = route;
  return crypto.formatDigest(crypto.hash('sha-256', canonicalJson(JSON.parse(JSON.stringify({ version: 1, provider: where, route: what })) as JsonValue)));
}

/** The same configuration with one chat route for every chat task: for examining a model, so that no other answers in its place. */
export function onlyRoute(config: GatewayConfig, routeId: string): GatewayConfig | undefined {
  const route = config.routes.find(({ id, use }) => id === routeId && use === 'chat');
  if (!route) return undefined;
  const embeddings = config.routes.filter(({ use }) => use === 'embedding');
  const { cache: _cache, ...rest } = config;
  // Under a tier of its own, which no other route has.
  const tier = 'under-test';
  const { embed } = config.tasks;
  return Object.freeze({ ...rest, routes: [{ ...route, tier }, ...embeddings], tasks: { ...Object.fromEntries(MODEL_TASK_CLASSES.map((task) => [task, [tier]])), ...(embed ? { embed } : {}) }, tenants: {} });
}
