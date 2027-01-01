/**
 * The composition root: the one place where the modules are given to each other and the concrete
 * adapters are made. It runs outside every tenant's flow, because what a module keeps for later
 * runs in the context in which the module was made.
 */
import { readFile } from 'node:fs/promises';
import { createActionGateway, createDnsResolver, createNodeTransport, createOutbound, createPgClientFactory, createTokenExchanger, type ActionGateway, type Outbound, type Transport } from '@ameen/action-gateway';
import { DEFAULT_LIMITS, createAgentRuntime, type AgentRuntime, type RuntimeMode } from '@ameen/agent-runtime';
import { CALL, WHATSAPP } from '@ameen/channels';
import { createIdentity, createRecorderLines, decodeToken, type Identity, type Recorder } from '@ameen/identity';
import {
  ErrorCodes, PlatformError, bindTenantContext, createLocalSigningService, cryptoRegistry, currentTenant, isTrialId, isoTimestamp, platformScope,
  type BillingPort, type Clock, type MacKey, type PlatformConfig, type PublicKeyRecord, type SecretRef, type SecretsPort, type SigningServicePort, type Tenant, type TenantKeysPort, type TenantScope, type TurnRequest,
} from '@ameen/kernel';
import { createKnowledge, type Knowledge, type PictureReader } from '@ameen/knowledge';
import type { Fetcher, ModelGateway, Secrets } from '@ameen/model-gateway';
import { createOverlays, createPackLoader, createPackRegistry, parseTrustedKeys, synonymsOf, type HookModules, type LoadedPack, type Overlays, type PackRegistry } from '@ameen/packs';
import { createPolicy, type DecisionFacts, type Policy } from '@ameen/policy';
import { MemoryStore, PostgresStore, SqliteStore, type SealingOptions, type StoreAdapter } from '@ameen/store';
import { sealingFor } from './keys/sealing.js';
import { createTrust, type LedgerSigner, type Trust } from '@ameen/trust';
import { createControlPlane, createMetering, loadFrameworks, type ControlPlane, type Metering } from '@ameen/control-plane';
import type { ModelLifecycle } from '@ameen/evals';
import { createDocumentBilling } from './billing.js';
import { modelsOf } from './models.js';
import { packTrust } from './pack-trust.js';
import { mayCallModelOf } from './model-use.js';
import { createHostProof, createTxtResolver, type TxtResolver } from './host-proof.js';
import { createIdentityReads, type IdentityReads } from './identity-reads.js';
import { createGuardedKeySetFetcher } from './key-sets.js';
import { createKnowledgeFetcher } from './knowledge-fetch.js';
import { errorFields, type Log } from './log.js';
import { createProcessReader, type ProcessReader } from './reader/index.js';
import { createPictureReader, type ProcessPictureReader } from './reader/pictures.js';
import { RESERVED_TENANT, createPlatformLog, reservedScope } from './platform-log.js';
import { decisionFactsOf, keepingOf } from './personal.js';
import { createPlatformMode, type PlatformMode } from './platform-mode.js';
import { createSandbox } from './sandbox.js';
import { makeSigningKeys, openSecrets, readPeppers, readSecret } from './secrets.js';
import { signerFromSecret, signerOver } from './signing.js';
import type { OperatorSettings } from './settings.js';
import type { HeaderSource, Telemetry } from './telemetry/index.js';
import { createSecurityExport, type SecurityExport } from './security-export/index.js';
import { createWhatsApp, type WhatsApp } from './whatsapp/index.js';
import { createCalls, type Calls } from './calls/index.js';
import { createVoice, type Voice } from './voice/index.js';
import { speakersOf } from './voice/speakers.js';
import { hostsOfTrials, signUpOf } from './trials/index.js';
import { closedToTrials } from './trials/outbound.js';
import { ownConnectors, type OwnConnectors } from './own-connectors.js';
import { createWebSettings, type WebSettingsStore } from './web-settings.js';

export interface ModulesInput {
  readonly config: PlatformConfig;
  readonly settings: OperatorSettings;
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Told what the start works on next. */
  readonly onStage: (stage: string) => void;
  readonly hooks: HookModules;
  readonly clock: Clock;
  readonly log: Log;
  readonly telemetry: Telemetry;
  readonly nodeId: string;
  /** For tests, in place of the network. */
  readonly transport?: Transport;
  /** For tests, in place of the network to the models. */
  readonly fetcher?: Fetcher;
  /** For tests, in place of the DNS. */
  readonly txt?: TxtResolver;
  /** For tests, in place of the program that reads pictures. */
  readonly pictures?: PictureReader;
  /** A signing service outside the platform, in place of the keys of SIGNING_KEY_REF. Nothing in the platform makes one: see docs/guides/signing.md. */
  readonly signing?: SigningServicePort;
  /** Whatever sends invoices, in place of documents that a person takes. Nothing in the platform makes one: see docs/guides/usage-and-plans.md. */
  readonly billing?: BillingPort;
  /** Connectors of kinds of their own. Nothing in the platform makes one: see docs/guides/write-a-connector.md. */
  readonly connectors?: OwnConnectors;
  /** For tests: stands between the modules and the store. */
  readonly wrapStore?: (store: StoreAdapter) => StoreAdapter;
}

/** What went wrong without anybody being told by a refusal. The monitor watches these. */
export interface Failures {
  checkpoints: number;
  damagedLedgers: number;
  signIns: number;
}

export interface Modules {
  readonly config: PlatformConfig;
  readonly settings: OperatorSettings;
  readonly clock: Clock;
  readonly store: StoreAdapter;
  readonly secrets: Secrets;
  readonly outbound: Outbound;
  readonly trust: Trust;
  readonly signerKeys: readonly PublicKeyRecord[];
  readonly identity: Identity;
  readonly identityReads: IdentityReads;
  readonly policy: Policy;
  /** What is remembered of decisions. Settled before the store closes. */
  readonly facts: DecisionFacts;
  readonly packs: readonly LoadedPack[];
  readonly registry: PackRegistry;
  readonly overlays: Overlays;
  readonly gateway: ActionGateway;
  readonly models: ModelGateway;
  /** Which models are in service. Settled before the store closes. */
  readonly modelLife: ModelLifecycle;
  readonly knowledge: Knowledge;
  /** Reads documents, each in a process of its own. Closed before the store. */
  readonly reader: ProcessReader;
  /** Where the operator had pictures read: the processes that do. */
  readonly pictureReader?: ProcessPictureReader;
  readonly runtime: AgentRuntime;
  readonly mode: PlatformMode;
  readonly web: WebSettingsStore;
  /** The channel by which customers write from WhatsApp. Off until a tenant turns it on. */
  readonly whatsapp: WhatsApp;
  /** Lets customers speak in the chat of the site. Off until a tenant turns it on. */
  readonly voice: Voice;
  /** Lets customers call. Off until a tenant turns it on. */
  readonly calls: Calls;
  /** Brings security events to the address a tenant named for them. */
  readonly securityExport: SecurityExport;
  /** What tenants use, and whether something new may be begun. */
  readonly metering: Metering;
  readonly controlPlane: ControlPlane;
  /** Records of requests the server itself refused, written after the answer. */
  readonly refusals: Recorder;
  readonly failures: Failures;
  /** Closed after everything else, with the last lines of the log. */
  readonly telemetry: Telemetry;
}

const networkFetcher: Fetcher = (url, init) => fetch(url, init);

/** The key service of this deployment: what the store seals with. */
async function sealingOf({ config, log }: ModulesInput, secrets: Secrets): Promise<SealingOptions> {
  const ref = config.keys.wrappingKeyRef;
  const wrapping = ref === undefined ? undefined : await readSecret(secrets, ref, 'the wrapping key (keys.wrappingKeyRef)');
  return sealingFor(config, wrapping, {
    unwrapped: () => log('warn', 'keys.not_wrapped', { hint: 'the keys of the tenants are kept readable; set WRAPPING_KEY_REF (npm run make:wrapping-key)' }),
    adopting: () => log('warn', 'keys.unsealed_adopted', { hint: 'a key of a tenant that is kept as it is will be taken and sealed, whoever put it there; unset KEYS_UNSEALED once every tenant was served' }),
    notRenewed: (error) => log('warn', 'keys.not_sealed_again', { ...errorFields(error), hint: 'a key of a tenant is still sealed under an earlier wrapping key; keep that entry in WRAPPING_KEY_REF' }),
  });
}

async function openStore(input: ModulesInput, secrets: Secrets): Promise<StoreAdapter> {
  const { config, clock, log } = input;
  const { kind, path = '', urlRef = '', poolSize } = config.store;
  const shared = { clock, drainTimeoutMs: 10_000, onError: (error: unknown) => log('error', 'store.background_failure', errorFields(error)), sealing: await sealingOf(input, secrets) };
  if (kind === 'memory') return new MemoryStore(shared);
  if (kind === 'postgres') return new PostgresStore({ ...shared, url: await readSecret(secrets, urlRef, 'the database (store.urlRef)'), poolSize });
  const store = new SqliteStore({ ...shared, path });
  // One file on one machine: its schema is brought up to date here. PostgreSQL is migrated by the owner role, before a start.
  await store.platform.migrate(platformScope());
  return store;
}

/** The headers a collector asks for, such as its key. They are the operator's, so they are read for the platform. */
function collectorHeaders({ config }: ModulesInput, secrets: Secrets): HeaderSource | undefined {
  const ref = config.telemetry.headersRef;
  return ref === undefined ? undefined : { read: () => readSecret(secrets, ref, 'the collector (telemetry.headersRef)'), forget: () => secrets.forget(ref) };
}

/** Every signer is a signing service behind the kernel's port: the one in this process, with the keys of the secret, unless another was given. */
async function signerOf({ config, log, clock, signing }: ModulesInput, secrets: Secrets): Promise<LedgerSigner> {
  const ref = config.trust.signingKeyRef;
  if (signing) return signerOver(signing, { clock, log });
  if (ref !== undefined) return signerFromSecret(await readSecret(secrets, ref, 'the signing key (trust.signingKeyRef)'), { clock, log });
  log('warn', 'trust.signing_key.temporary', { hint: 'receipts of this process cannot be checked with the key of the next one' });
  return signerOver(createLocalSigningService(makeSigningKeys('temporary').map((key) => ({ key }))), { clock, log });
}

function trustOf(input: ModulesInput, store: StoreAdapter, signer: LedgerSigner, failures: Failures): Trust {
  const { clock, log } = input;
  const trust: Trust = createTrust({
    storage: store.storage, signer, clock, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT, ...(store.keys ? { keys: store.keys } : {}),
    onCheckpointFailure: (ledger, error) => {
      failures.checkpoints += 1;
      log('error', 'trust.checkpoint.failed', { ledger, ...errorFields(error) });
    },
    // Damage goes where the damaged ledger cannot swallow it: to the platform's own ledger and to the log. A rejection here is counted by the ledger.
    onIntegrityFailure: async (ledger, error) => {
      failures.damagedLedgers += 1;
      log('error', 'trust.ledger.damaged', { ledger, ...errorFields(error) });
      await trust.ledger.appendPlatform(platformScope(), { type: 'trust.ledger.damaged', actor: { kind: 'system', id: 'server' }, subject: `ledger:${ledger}`, data: { ledger, code: error.code, node: input.nodeId }, occurredAt: isoTimestamp(clock) });
    },
  });
  return trust;
}

async function loadPacks({ config, hooks, log }: ModulesInput, trust: Trust, clock: Clock): Promise<readonly LoadedPack[]> {
  const { directory, trustedKeysPath } = config.packs;
  const own = trustedKeysPath === undefined ? [] : parseTrustedKeys(await readFile(trustedKeysPath, 'utf8'));
  const packs = await createPackLoader({ trust: packTrust(config.environment, own), hooks }).loadAll(directory);
  for (const pack of packs) {
    if (pack.signature.notices.length === 0) continue;
    log('warn', 'packs.signature.notice', { pack: pack.id, notices: pack.signature.notices.length });
    await trust.ledger.appendPlatform(platformScope(), { type: 'packs.signature.notice', actor: { kind: 'system', id: 'server' }, subject: `pack:${pack.id}`, data: { version: pack.version, digest: pack.signature.digest, notices: [...pack.signature.notices] }, occurredAt: isoTimestamp(clock) });
  }
  return packs;
}

/** Whoever accepted that documents of strangers are read beside the secrets is told so at each start, and it is on record (decision 0097). */
async function noteReading({ config, log, clock, nodeId }: ModulesInput, trust: Trust): Promise<void> {
  if (config.environment !== 'production' || config.server.readerSocket !== undefined) return;
  log('warn', 'reader.without_walls', { hint: 'READ_WITHOUT_WALLS=accept: documents are read beside this server, with its user and its network; READER_SOCKET names a closed place' });
  await trust.ledger.appendPlatform(platformScope(), { type: 'reader.without_walls', actor: { kind: 'system', id: 'server' }, subject: `node:${nodeId}`, data: { accepted: 'READ_WITHOUT_WALLS' }, occurredAt: isoTimestamp(clock) });
}

/**
 * The verified name of a turn's customer: the `name` claim of the token they signed in with, which
 * identity has checked. A customer who is known but whose token is no longer there, as in a turn
 * that another node took up, has a name nobody can tell the model gateway to hide. That rejects,
 * and the runtime then goes on without a model.
 */
export async function customerName(scope: TenantScope, { customer, principal }: TurnRequest): Promise<string | undefined> {
  // The customer of a trial is made up, signs in without a token, and has no name.
  if (customer.id === undefined || isTrialId(scope.tenantId)) return undefined;
  if (principal?.subjectToken === undefined) throw new Error('the token of this customer is no longer there');
  const name = decodeToken(principal.subjectToken.reveal()).claims['name'];
  return typeof name === 'string' && name.trim() !== '' && name.length <= 200 ? name.trim() : undefined;
}

/**
 * Knowledge has a way out of its own. An address the operator opened for connectors is not open to
 * documents by that: here one person names a path and reads what it answers. No document and no
 * question goes to a model for a tenant that is in safe mode, is stopped, or may not have one at all.
 */
function knowledgeOf({ settings, clock, telemetry }: ModulesInput, { store, trust, models, registry, reader, pictures, transport }: Pick<Modules, 'store' | 'trust' | 'models' | 'registry' | 'reader'> & { readonly pictures: PictureReader | undefined } & { readonly transport: Transport }, modeOf: (scope: TenantScope) => Promise<RuntimeMode>): Knowledge {
  const { addresses, limits, nearness, outbound: allow } = settings.knowledge;
  return createKnowledge({
    storage: store.storage, model: models.model, ledger: trust.ledger, clock, crypto: cryptoRegistry, limits, nearness, reader, telemetry: telemetry.port, wordsOf: synonymsOf(registry), ...(pictures ? { pictures } : {}),
    ...(addresses ? { fetcher: createKnowledgeFetcher(closedToTrials(createOutbound({ transport, resolver: createDnsResolver(), allow }))) } : {}),
    mayCallModel: mayCallModelOf(registry, modeOf),
  });
}

/** Where documents are read in a closed place, that is the only place where they are. */
const socketOf = ({ server: { readerSocket } }: PlatformConfig): { readonly socket?: string } => (readerSocket === undefined ? {} : { socket: readerSocket });

/** A reader for pictures, where the operator switched a language on. */
function pictureReaderOf({ config, settings, clock, log }: ModulesInput, ledger: Trust['ledger']): ProcessPictureReader | undefined {
  const { pictures } = settings.knowledge;
  return pictures && pictures.languages.length > 0 ? createPictureReader({ languages: pictures.languages, models: pictures.models, settings: pictures.limits, log, ledger, clock, ...socketOf(config) }) : undefined;
}

function runtimeOf(input: ModulesInput, parts: Pick<Modules, 'store' | 'identity' | 'trust' | 'registry' | 'gateway' | 'models' | 'modelLife' | 'knowledge' | 'mode' | 'web' | 'whatsapp' | 'calls' | 'metering'>): AgentRuntime {
  const { config, clock, settings, nodeId, telemetry } = input;
  const { turnTimeoutMs, modelTimeoutMs, maxToolSteps } = config.limits;
  const { store, identity, trust, registry, gateway, models, modelLife, knowledge, mode, web, whatsapp, calls, metering } = parts;
  return createAgentRuntime({
    storage: store.storage, ledger: trust.ledger, packs: registry, actions: gateway, model: models.model, knowledge, consent: trust.consent, clock, nodeId, telemetry: telemetry.port, erasures: trust.erasures, identity, outbound: whatsapp.outbound,
    platformMode: () => mode.current(), timeZone: (tenant: Tenant) => web.timeZone(tenant), customerName: (scope, request) => ({ [WHATSAPP]: whatsapp.nameOf, [CALL]: calls.nameOf }[request.channel.kind] ?? customerName)(scope, request), requiredConsent: settings.requiredConsent, onTurn: modelLife.noteTurn, proposals: modelLife.proposals,
    // In a call the minutes are asked about here too: what goes to people when they are used up is the engine's to say.
    allowance: async (scope, asked) => {
      const measure = (await metering.limiter.turn(scope, asked)) ?? (asked.channel === CALL && (await metering.limiter.calls(scope)) ? 'callMinutes' : undefined);
      return measure === undefined ? undefined : { measure };
    },
    // A turn always runs in its tenant's flow here: the way in and the worker enter it first.
    limits: { turnTimeoutMs, modelTimeoutMs, maxToolSteps, leaseMs: Math.max(DEFAULT_LIMITS.leaseMs, 2 * turnTimeoutMs) },
  });
}

/** A line is named, and what was heard is proven, by a key of the tenant and by nothing else. A store that has none has neither. */
const keysOf = ({ keys }: StoreAdapter): Pick<TenantKeysPort, 'digest'> => keys ?? { digest: () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE, 'server: this store keeps no keys of tenants')) };

function whatsappOf(input: ModulesInput, { store, trust, secrets, outbound, identity, registry, runtime }: Pick<Modules, 'store' | 'trust' | 'secrets' | 'outbound' | 'identity' | 'registry'> & { readonly runtime: () => AgentRuntime }): WhatsApp {
  const { config, settings, clock } = input;
  return createWhatsApp({ storage: store.storage, keys: keysOf(store), ledger: trust.ledger, secrets, outbound, identity, packs: registry, trust, requiredConsent: settings.requiredConsent, runtime, clock, crypto: cryptoRegistry, api: settings.whatsappApi, leaseMs: jobLeaseMs(config), production: config.environment === 'production' });
}

function voiceOf(input: ModulesInput, { store, trust, secrets, registry, metering, transport }: Pick<Modules, 'store' | 'trust' | 'secrets' | 'registry' | 'metering'> & { readonly transport: Transport }, modeOf: (scope: TenantScope) => Promise<RuntimeMode>): Voice {
  const { config, settings, clock, log } = input;
  const speakers = speakersOf(settings.speech, { transport, resolver: createDnsResolver(), secrets: { ...operatorSecrets(secrets), forget: (ref) => secrets.forget(ref) }, crypto: cryptoRegistry, production: config.environment === 'production' });
  return createVoice({ speakers, kv: store.storage.kv, keys: keysOf(store), ledger: trust.ledger, crypto: cryptoRegistry, clock, log, consent: trust.consent, requiredConsent: settings.requiredConsent, mayCallModel: mayCallModelOf(registry, modeOf), usedUp: (scope) => metering.limiter.voice(scope) });
}

function callsOf(input: ModulesInput, { store, trust, secrets, identity, registry, metering, runtime }: Pick<Modules, 'store' | 'trust' | 'secrets' | 'identity' | 'registry' | 'metering'> & { readonly runtime: () => AgentRuntime }): Calls {
  const { config, settings, clock, log } = input;
  return createCalls({ kv: store.storage.kv, keys: keysOf(store), ledger: trust.ledger, secrets, identity, packs: registry, trust, requiredConsent: settings.requiredConsent, runtime, usedUp: (scope) => metering.limiter.calls(scope), mayCallModel: mayCallModelOf(registry, (scope) => runtime().switches.mode(scope)), clock, crypto: cryptoRegistry, log, production: config.environment === 'production' });
}

function meteringOf({ clock, log }: ModulesInput, { storage, trust, models }: Pick<Modules, 'trust' | 'models'> & Pick<StoreAdapter, 'storage'>): Pick<Modules, 'metering'> & { readonly onUsageTrouble: (what: string, error: unknown) => void } {
  const onUsageTrouble = (what: string, error: unknown): void => log('error', 'usage.trouble', { what, ...errorFields(error) });
  return { onUsageTrouble, metering: createMetering({ storage, ledger: trust.ledger, usage: models.usage, clock, home: () => reservedScope(platformScope()), onDoubt: (error) => onUsageTrouble('the clock of this server', error), onTrouble: (scope, error) => onUsageTrouble(`limit of ${scope.tenantId}`, error) }) };
}

/** How somebody signs up by themselves, where the operator wrote that they can. */
function trialsOf({ config, settings, log }: ModulesInput, { store, outbound, secrets, packs }: Pick<Modules, 'store' | 'outbound' | 'secrets' | 'packs'>): Pick<Parameters<typeof createControlPlane>[0], 'signUp' | 'keyed' | 'onTrialTrouble'> {
  const signUp = signUpOf(settings, { config, outbound, secrets, packs });
  return {
    ...(signUp ? { signUp } : {}),
    keyed: async (purpose, text) => (await keysOf(store).digest(reservedScope(platformScope()), purpose, text)).replace(/^[^:]*:/, ''),
    onTrialTrouble: (what, error) => log('error', 'trials.trouble', { what, ...errorFields(error) }),
  };
}

/** Longer than a turn may take, with what is sent for it. */
export const jobLeaseMs = ({ limits }: PlatformConfig): number => 2 * limits.turnTimeoutMs + 60_000;

/** Refusals are handed over from inside a tenant's flow and from outside of any; the writing always happens outside, for whichever ledger it is. */
function refusalsOf(trust: Trust, clock: Clock): Recorder {
  const lines = createRecorderLines({ clock, write: (scope, entry) => (scope === undefined ? trust.ledger.appendPlatform(platformScope(), entry) : trust.ledger.append(scope, entry)) });
  return Object.freeze({ ...lines, later: bindTenantContext(lines.later) });
}

/**
 * The secrets the operator's own settings name, such as that of a token service. They are read for the
 * platform, although they are needed in a tenant's flow: a tenant could not name them, and need not be able to.
 */
function operatorSecrets(secrets: Secrets): Pick<SecretsPort, 'resolve'> {
  const read = bindTenantContext((ref: SecretRef) => secrets.resolve(platformScope(), ref));
  return { resolve: async (_scope, ref) => read(ref) };
}

function identityOf(input: ModulesInput, parts: { readonly store: StoreAdapter; readonly trust: Trust; readonly secrets: Secrets; readonly outbound: Outbound; readonly peppers: readonly MacKey[] }): Identity {
  const { settings, clock, log } = input;
  const { store: { storage, platform }, trust, outbound } = parts;
  const exchanger = createTokenExchanger({ outbound, secrets: operatorSecrets(parts.secrets), services: settings.tokenServices, clock });
  return createIdentity({
    storage, platform, ledger: trust.ledger, clock, crypto: cryptoRegistry, keySetFetcher: createGuardedKeySetFetcher(outbound), platformIssuers: settings.platformIssuers, exchangers: { 'token-service': exchanger },
    reservedHosts: [...settings.reservedHosts, ...(settings.consoleHost === undefined ? [] : [settings.consoleHost]), ...hostsOfTrials(settings.signUp)], apiKeyPeppers: parts.peppers, hostProof: createHostProof(input.txt ?? createTxtResolver(), log),
  });
}

/** Opens the store and puts every module together. When something fails, the store is closed again. */
export async function createModules(input: ModulesInput): Promise<Modules> {
  const { config, settings, clock, log, telemetry } = input;
  const secrets = openSecrets({ config, settings, environment: input.environment, fetcher: networkFetcher, clock });
  await telemetry.open(collectorHeaders(input, secrets));
  input.onStage('store');
  const opened = await openStore(input, secrets);
  // The keys are those of the store that was opened here, whatever a test puts around it: a person is never named without them.
  const store: StoreAdapter = { ...(input.wrapStore?.(opened) ?? opened), ...(opened.keys ? { keys: opened.keys } : {}) };
  try {
    await store.platform.ready(platformScope());
    const { storage, platform } = store;
    input.onStage('signing_key');
    const signer = await signerOf(input, secrets);
    const failures: Failures = { checkpoints: 0, damagedLedgers: 0, signIns: 0 };
    const trust = trustOf(input, store, signer, failures);
    const transport = input.transport ?? createNodeTransport();
    const outbound = closedToTrials(createOutbound({ transport, resolver: createDnsResolver(), allow: settings.outbound }));
    const identity = identityOf(input, { store, trust, secrets, outbound, peppers: await readPeppers(secrets, settings.apiKeyPeppers) });
    const policy = createPolicy({ storage, ledger: trust.ledger, identity, clock });
    const facts = decisionFactsOf({ storage, trust, clock, log });
    if (config.environment === 'production' && settings.apiKeyPeppers.length === 0) log('warn', 'identity.api_key_peppers.none', { hint: 'apiKeyPeppers in the operator settings names the secrets mixed into the hashes of API keys' });
    input.onStage('packs');
    const packs = await loadPacks(input, trust, clock);
    const frameworks = await loadFrameworks(config.evidence.directory);
    if (frameworks.frameworks.length === 0) log('warn', 'evidence.frameworks.none', { hint: 'FRAMEWORKS_DIR names no tables: no pack of evidence can be made' });
    await noteReading(input, trust);
    // One time for the gateway, the overlays and the registry: an action whose pack names none has the same everywhere.
    const defaultTimeoutMs = config.limits.actionTimeoutMs;
    const overlays = createOverlays({ storage, ledger: trust.ledger, identity, packs, installed: async () => currentTenant().packIds, clock, crypto: cryptoRegistry, defaultTimeoutMs });
    policy.approvals.register(overlays.changeKind);
    const registry = createPackRegistry({ packs, installed: async () => currentTenant().packIds, overlays, defaultTimeoutMs });
    const gateway = createActionGateway({
      storage, ledger: trust.ledger, policy: policy.engine, packs: registry, identity, clock, secrets, hooks: registry.hooks, fixtures: registry.fixtures,
      connectors: { outbound, postgres: createPgClientFactory(), adapters: ownConnectors(input.connectors, { outbound, secrets, clock }) }, limits: { defaultTimeoutMs, maxResultBytes: config.limits.resultBytes }, secretSchemes: config.secrets.schemes, telemetry: telemetry.port, erasures: trust.erasures, facts,
    });
    for (const kind of gateway.changeKinds) policy.approvals.register(kind);
    input.onStage('models');
    const { models, modelLife, examine } = await modelsOf(input, { store, trust, identity, secrets, signer, packs, fetcher: networkFetcher });
    const reader = createProcessReader({ settings: settings.knowledge.reading, log, ...socketOf(config) });
    const pictureReader = pictureReaderOf(input, trust.ledger);
    const knowledge = knowledgeOf(input, { store, trust, models, registry, reader, pictures: input.pictures ?? pictureReader, transport }, (scope) => runtime.switches.mode(scope));
    const { metering, onUsageTrouble } = meteringOf(input, { storage, trust, models });
    const mode = createPlatformMode({ storage, ledger: trust.ledger, clock, log });
    const web = createWebSettings({ storage, ledger: trust.ledger, identity, clock, limits: config.limits });
    const whatsapp = whatsappOf(input, { store, trust, secrets, outbound, identity, registry, runtime: () => runtime });
    const voice = voiceOf(input, { store, trust, secrets, registry, metering, transport }, (scope) => runtime.switches.mode(scope));
    const calls = callsOf(input, { store, trust, secrets, identity, registry, metering, runtime: () => runtime });
    const runtime: AgentRuntime = runtimeOf(input, { store, identity, trust, registry, gateway, models, modelLife, knowledge, mode, web, whatsapp, calls, metering });
    trust.register(keepingOf({ storage, models, gateway, runtime, facts, whatsapp, calls }));
    const securityExport = createSecurityExport({ storage, ledger: trust.ledger, secrets, outbound, clock, crypto: cryptoRegistry, node: input.nodeId, log });
    const controlPlane = createControlPlane({ storage, platform, trust, signer, identity, policy, facts, packs, registry, overlays, gateway, models, modelLife, examine, knowledge, runtime, web, securityExport, whatsapp, voice, calls, metering, billing: input.billing ?? createDocumentBilling(), onUsageTrouble, ...trialsOf(input, { store, outbound, secrets, packs }), ...(settings.invoicesKeptMonths === undefined ? {} : { invoicesKeptMonths: settings.invoicesKeptMonths }), frameworks, mode, credentials: secrets, sandbox: createSandbox({ packs, clock, defaultTimeoutMs, secretSchemes: config.secrets.schemes }), reservedScope, clock, crypto: cryptoRegistry, ...(config.region === undefined ? {} : { region: config.region }) });
    for (const kind of [...identity.changes.kinds, ...controlPlane.kinds]) policy.approvals.register(kind);
    policy.ruleSets.beforeApproval(controlPlane.beforeRules);
    const refusals = refusalsOf(trust, clock);
    return Object.freeze({ config, settings, clock, store, secrets, outbound, trust, signerKeys: await signer.publicKeys(), identity, identityReads: createIdentityReads(identity), policy, facts, packs, registry, overlays, gateway, models, modelLife, knowledge, reader, ...(pictureReader ? { pictureReader } : {}), runtime, mode, web, whatsapp, voice, calls, securityExport, metering, controlPlane, refusals, failures, telemetry });
  } catch (error) {
    await store.platform.close(platformScope()).catch(() => undefined);
    throw error;
  }
}
