/** One process of the platform: what its role runs, how it starts, and how it stops without losing a turn. */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Transport } from '@ameen/action-gateway';
import { createWebChannel } from '@ameen/channels';
import { ErrorCodes, PlatformError, createIdGenerator, cryptoRegistry, loadConfig, platformScope, systemClock, type BillingPort, type Clock, type PlatformConfig, type SigningServicePort } from '@ameen/kernel';
import type { HookModules } from '@ameen/packs';
import { describeRoutes } from '@ameen/control-plane';
import { createCaretaker, type Caretaker } from './caretaker.js';
import type { TxtResolver } from './host-proof.js';
import { createAdmin } from './http/admin.js';
import { createAddresses } from './http/address.js';
import { createApi, currenciesOf, localeFor, noticeOf } from './http/api.js';
import { loadAssets } from './http/assets.js';
import { loadConsole } from './http/console-assets.js';
import { createEntrance } from './http/enter.js';
import { createRateLimits } from './http/limits.js';
import { createListener, type Listener } from './http/listener.js';
import { createSignIn } from './http/sign-in.js';
import { createTrialsHttp } from './http/trials.js';
import { withTrials } from './trials/door.js';
import { createTrialSignIn } from './trials/sign-in.js';
import { createStreams, type Streams } from './http/stream.js';
import { createLog, errorFields, type Log } from './log.js';
import type { Fetcher } from '@ameen/model-gateway';
import { createModules, jobLeaseMs, type Modules } from './modules.js';
import { countersOf, createMonitor, type Counters, type Monitor } from './monitor.js';
import { checkConfig } from './preflight.js';
import { createRefusals, type Refusals } from './refusals.js';
import { createExporter, type Exporter } from './security-export/index.js';
import { createSessions } from './sessions.js';
import type { StoreAdapter } from '@ameen/store';
import type { PictureReader } from '@ameen/knowledge';
import type { OwnConnectors } from './own-connectors.js';
import { parseOperatorSettings, type OperatorSettings } from './settings.js';
import { createTelemetry, type TelemetryOptions } from './telemetry/index.js';
import { createWhatsAppHttp } from './http/whatsapp.js';
import { createCallsHttp } from './http/calls.js';
import { createWorker, type Worker } from './worker.js';

export interface ServerOptions {
  /** The configuration as `loadConfig` takes it, such as from `configFromEnv(process.env)`. */
  readonly config: unknown;
  /** The code of the packs' hooks this build contains. */
  readonly hooks?: HookModules;
  /** What `env:` secret references are read from. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly clock?: Clock;
  readonly log?: Log;
  /** Told what the start works on next. */
  readonly onStage?: (stage: string) => void;
  /** For tests, in place of the network. */
  readonly transport?: Transport;
  /** For tests, in place of the program that reads pictures. */
  readonly pictures?: PictureReader;
  /** For tests, in place of the DNS. */
  readonly txt?: TxtResolver;
  /** For tests, in place of the network to the models. */
  readonly fetcher?: Fetcher;
  /** For tests: how often what is measured is sent, and where the lines of the `console` exporter go. */
  readonly telemetry?: Pick<TelemetryOptions, 'timing' | 'write'>;
  /** A signing service outside the platform, in place of the keys of SIGNING_KEY_REF: whoever starts the server in a program of their own gives it. */
  readonly signing?: SigningServicePort;
  /** Whatever sends invoices, in place of documents that a person takes: whoever starts the server in a program of their own gives it. */
  readonly billing?: BillingPort;
  /** Connectors of kinds the platform does not have: whoever starts the server in a program of their own gives them. */
  readonly connectors?: OwnConnectors;
  /** For tests: stands between the modules and the store, such as to let a write fail. */
  readonly wrapStore?: (store: StoreAdapter) => StoreAdapter;
  /** The operator's settings as a value, in place of their file. For tests and the demonstration: refused in production. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

export interface PlatformServer {
  /** Where the API is served. A worker serves its health there and nothing else. */
  readonly address: { readonly host: string; readonly port: number };
  readonly role: PlatformConfig['role'];
  /** For administration in the same process, and for tests. */
  readonly modules: Modules;
  counters(): Counters;
  /** Looks after every tenant now, as the worker does from time to time. */
  readonly caretaker: Pick<Caretaker, 'round'>;
  /** Brings the security events of every tenant to its SIEM, in a process that has a worker. */
  readonly exporter?: Pick<Exporter, 'sweep'>;
  /** Stops without losing a turn. Calling it again gives the same stop. */
  stop(): Promise<void>;
}

/** After `/readyz` says no, the balancer in front needs a moment to notice before connections are refused. */
const NOTICE_MS = 500;
/** How long the store may take to close. A database that does not answer does not keep the process. */
const CLOSE_MS = 15_000;
/** What is still counted of a new model gets so long. A call beside a served one that takes longer is lost, and nothing with it. */
const MODELS_MS = 5000;
/** What is measured gets so long to leave, beside the store that closes, and a last line of the log so long after it. */
const TOLD_MS = 3000;
const LAST_LINE_MS = 500;
/** A request to a tenant's SIEM that is on its way gets so long to end. If it does not, its events are sent again. */
const EXPORT_MS = 2000;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** What the work gives, or `late` when it takes longer. The clock stops with the work: one that ran on would keep the process there after everything has ended. */
async function within<T, L>(work: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<L>((resolve) => void (timer = setTimeout(resolve, ms, late)))]);
  } finally {
    clearTimeout(timer);
  }
}

interface Parts {
  readonly config: PlatformConfig;
  readonly modules: Modules;
  readonly log: Log;
  readonly listener: Listener;
  readonly streams: Streams;
  readonly monitor: Monitor;
  readonly worker: Worker | undefined;
  readonly caretaker: Caretaker;
  readonly exporter: Exporter | undefined;
  readonly http: Server;
}

async function settingsOf(config: PlatformConfig, given: ServerOptions['settings']): Promise<OperatorSettings> {
  const { settingsPath, readerSocket } = config.server;
  const read = (text: string): OperatorSettings => parseOperatorSettings(text, config.secrets.schemes, readerSocket !== undefined);
  if (given !== undefined) {
    if (config.environment === 'production' || settingsPath !== undefined) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the settings of the operator come from their file');
    return read(JSON.stringify(given));
  }
  return read(settingsPath === undefined ? '{}' : await readFile(settingsPath, 'utf8'));
}

async function listenerOf(modules: Modules, log: Log, refusals: Refusals, streams: Streams): Promise<Listener> {
  const { config, clock, store, identity, web, runtime, registry, trust, settings } = modules;
  const now = (): number => clock.now();
  const channel = createWebChannel();
  const rates = createRateLimits({ storage: store.storage, crypto: cryptoRegistry, now, onLimit: (scope, limit) => refusals.note(scope, 'server.limit.reached', limit, { limit }) });
  const sessions = createSessions({ storage: store.storage, crypto: cryptoRegistry, erasures: trust.erasures, now, onForeign: (scope) => refusals.note(scope, 'server.request.refused', 'session', { reason: 'session_of_another' }) });
  const trialSignIn = createTrialSignIn({ storage: store.storage, crypto: cryptoRegistry, clock });
  const addresses = createAddresses(config.server.trustedProxies, config.server.forwardedHost);
  const entrance = createEntrance({ addresses, ...(settings.signUp === undefined ? {} : { trials: { domain: settings.signUp.trials, signIn: trialSignIn } }), identity, platform: store.platform, web, rates, refusals, clock, perAddress: config.limits.tenantRequestsPerMinute, checksInLine: Math.floor(config.limits.tenantRequestsInFlight / 4), ...(settings.consoleHost === undefined ? {} : { consoleHost: settings.consoleHost }) });
  const voice = modules.voice.forVisits({
    sessions, runtime, localeOf: ({ tenant }, asked) => localeFor(tenant, asked), disclosureOf: async (scope, locale) => String((await noticeOf(registry, scope, locale))['text']), currenciesOf: (scope) => currenciesOf(registry, scope),
    onLimit: (scope) => refusals.note(scope, 'server.limit.reached', 'voice', { limit: 'voice' }),
  });
  const api = createApi({ runtime, channel, sessions, packs: registry, consent: trust.consent, requiredConsent: settings.requiredConsent, web, voice, calls: modules.calls });
  const assets = await loadAssets(config.server.widgetDirectory);
  if (!assets.ready) log('warn', 'widget.not_built', { hint: 'npm run typecheck builds apps/widget' });
  const console = await loadConsole(config.server.consoleDirectory);
  if (!console.ready) log('warn', 'console.not_built', { hint: 'npm run build:console builds apps/console' });
  const signIn = withTrials(createSignIn({ identity, outbound: modules.outbound, storage: store.storage, crypto: cryptoRegistry, clock, production: config.environment === 'production' }), trialSignIn, config.environment === 'production');
  const admin = createAdmin({ entrance, controlPlane: modules.controlPlane, signIn, failures: modules.failures, ledger: trust.ledger, clock, assets: console, description: JSON.stringify(describeRoutes(modules.controlPlane.routes, '/admin/api')), refusals, log, bodyMs: 10_000, production: config.environment === 'production' });
  const openapi = JSON.stringify(JSON.parse(await readFile(new URL('../openapi.json', import.meta.url), 'utf8')));
  const ready = (): Promise<boolean> => store.platform.ready(platformScope()).then(() => true);
  const whatsapp = createWhatsAppHttp({ entrance, whatsapp: modules.whatsapp, identity, outbound: modules.outbound, refusals, crypto: cryptoRegistry, clock, log, bodyMs: 10_000, production: config.environment === 'production' });
  const calls = createCallsHttp({ entrance, calls: modules.calls, refusals, clock, bodyMs: 5000 });
  const trials = createTrialsHttp({ settings: settings.signUp, trials: modules.controlPlane.trials, signIn: trialSignIn, packs: modules.packs, addresses, entrance, ledger: trust.ledger, refusals, crypto: cryptoRegistry, clock, log, bodyMs: 10_000, production: config.environment === 'production' });
  return createListener({ trials, entrance, api, voice, admin, whatsapp, calls, assets, streams, channel, openapi, ids: createIdGenerator({ clock }), log, telemetry: modules.telemetry.port, ready, maxInFlight: config.limits.requestsInFlight, maxPerTenant: config.limits.tenantRequestsInFlight });
}

function httpServer(listener: Listener, { role, limits, server: { keepAliveMs } }: PlatformConfig): Server {
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000, keepAliveTimeout: keepAliveMs, maxHeaderSize: 32_768 }, (request, response) => {
    // A worker serves its health and nothing else.
    if (role === 'worker' && !['/livez', '/readyz'].includes(request.url ?? '')) return void response.writeHead(404).end();
    listener.handle(request, response);
  });
  server.maxConnections = 10_000;
  // A connection on which nothing moves for longer than any turn takes is dropped, such as one of a client that does not read its answer.
  server.setTimeout(limits.turnTimeoutMs + 60_000);
  return server;
}

/**
 * The order matters. First the node says it is not ready, so that nothing new is sent to it. Then it
 * takes no new request, while the turns that run come to their end. Whatever has not ended in time
 * stays in the store with its lease, and another node takes it up. The store is closed last.
 */
async function drain({ config, modules, log, listener, streams, monitor, worker, caretaker, exporter, http }: Parts): Promise<void> {
  const graceMs = config.server.shutdownGraceMs;
  log('info', 'server.stopping', { inFlight: listener.inFlight() });
  listener.announceStop();
  const jobs = worker?.stop();
  // What it did not send yet stays in the ledger, and is sent by the next worker.
  const exported = exporter?.stop();
  await pause(Math.min(NOTICE_MS, graceMs));
  listener.stopAccepting();
  const closed = new Promise<void>((resolve) => void http.close(() => resolve()));
  http.closeIdleConnections();
  const ended = await within(Promise.all([listener.idle().then(() => Promise.all([modules.calls.settled(), modules.controlPlane.trials.settled()])), jobs]).then(() => true), graceMs, false);
  if (!ended) log('warn', 'server.stop.unfinished', { inFlight: listener.inFlight() });
  // Nobody waits any longer for a document that is still being read, and no process outlives this one.
  await Promise.all([modules.reader.close(), modules.pictureReader?.close()]);
  streams.endAll();
  http.closeIdleConnections();
  // Answers that were just written get a moment to leave; then the connections go.
  await within(closed, 500, undefined);
  http.closeAllConnections();
  await closed;
  await Promise.all([monitor.stop(), caretaker.stop(), within(Promise.resolve(exported), EXPORT_MS, undefined)]);
  await within(modules.models.settled().then(() => modules.modelLife.settled()), MODELS_MS, undefined);
  const written = (await Promise.all([modules.identity.settled(5000), modules.refusals.settled(5000), within(modules.facts.settled().then(() => true), 5000, false)])).every(Boolean);
  if (!written) log('error', 'server.records.unwritten', {});
  const { telemetry } = modules;
  const toldBy = performance.now() + TOLD_MS;
  const told = telemetry.flush(TOLD_MS);
  const shut = modules.store.platform.close(platformScope()).then(() => true, (error: unknown) => (log('error', 'store.close.failed', errorFields(error)), true));
  if (!(await within(shut, CLOSE_MS, false))) log('error', 'store.close.late', {});
  log('info', 'server.stopped', { clean: ended });
  await told;
  await telemetry.close(Math.max(LAST_LINE_MS, toldBy - performance.now()));
}

function listen(http: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, () => {
      http.off('error', reject);
      resolve((http.address() as AddressInfo).port);
    });
  });
}

/** Starts one process. Rejects, with everything closed again, when anything it needs is missing or unsafe. Call it outside every tenant's flow. */
export async function startServer(options: ServerOptions): Promise<PlatformServer> {
  const config = loadConfig(options.config);
  checkConfig(config);
  const clock = options.clock ?? systemClock;
  const { role, server } = config;
  const { logLevel: level, serviceName: service } = config.telemetry;
  const nodeId = createIdGenerator({ clock }).next('node');
  const telemetry = createTelemetry({ config: config.telemetry, environment: config.environment, nodeId, clock, log: options.log ?? createLog({ level, service, clock }), ...(options.telemetry ?? {}) });
  const { log } = telemetry;
  const began = performance.now();
  const onStage = (stage: string): void => {
    options.onStage?.(stage);
    log('info', 'server.start.stage', { stage, ms: Math.round(performance.now() - began) });
  };
  onStage('settings');
  const modules = await createModules({ onStage, config, settings: await settingsOf(config, options.settings), environment: options.environment ?? {}, hooks: options.hooks ?? {}, clock, log, telemetry, nodeId, ...(options.transport ? { transport: options.transport } : {}), ...(options.pictures ? { pictures: options.pictures } : {}), ...(options.fetcher ? { fetcher: options.fetcher } : {}), ...(options.txt ? { txt: options.txt } : {}), ...(options.wrapStore ? { wrapStore: options.wrapStore } : {}), ...(options.signing ? { signing: options.signing } : {}), ...(options.billing ? { billing: options.billing } : {}), ...(options.connectors ? { connectors: options.connectors } : {}) }).catch(async (error: unknown) => {
    await telemetry.close(LAST_LINE_MS);
    throw error;
  });
  try {
    onStage('switch');
    await modules.mode.refresh();
    onStage('listener');
    const refusals = createRefusals(modules.refusals, clock);
    const caretaker = createCaretaker({ platform: modules.store.platform, trust: modules.trust, gateway: modules.gateway, tidy: () => modules.controlPlane.tidy(), tidyTenant: (scope) => modules.controlPlane.tidyTenant(scope), tendKnowledge: (scope) => modules.knowledge.tend(scope), tendFigures: (scope) => modules.controlPlane.tendFigures(scope), tendUsage: (stopped) => modules.controlPlane.tendUsage(stopped), tendTrials: (stopped) => modules.controlPlane.trials.tend(stopped), telemetry: telemetry.port, log });
    const streams = createStreams();
    const listener = await listenerOf(modules, log, refusals, streams);
    const counters = (): Counters => countersOf(modules, refusals, caretaker);
    const monitor = createMonitor({ counters, refresh: () => modules.mode.refresh(), telemetry: telemetry.port, log });
    const worker = role === 'edge' ? undefined : createWorker({ store: modules.store, runtime: modules.runtime, retention: modules.trust.retention, knowledge: modules.knowledge, whatsapp: modules.whatsapp, prepare: (scope) => modules.web.get(scope), clock, log, workerId: nodeId, leaseMs: jobLeaseMs(config) });
    const exporter = role === 'edge' ? undefined : createExporter({ platform: modules.store.platform, delivery: modules.securityExport.delivery, telemetry: telemetry.port, log, now: () => clock.now() });
    const http = httpServer(listener, config);
    const port = await listen(http, server.host, server.port);
    if (modules.settings.signUp) modules.settings.signUp.listening.port = port;
    monitor.start();
    worker?.start();
    if (worker) caretaker.start();
    await exporter?.start();
    log('info', 'server.started', { role, environment: config.environment, store: config.store.kind, model: config.model.provider, port, node: nodeId });
    let stopping: Promise<void> | undefined;
    return { address: { host: server.host, port }, role, modules, counters, caretaker, ...(exporter ? { exporter } : {}), stop: () => (stopping ??= drain({ config, modules, log, listener, streams, monitor, worker, caretaker, exporter, http })) };
  } catch (error) {
    await modules.store.platform.close(platformScope()).catch(() => undefined);
    await telemetry.close(LAST_LINE_MS);
    throw error;
  }
}
