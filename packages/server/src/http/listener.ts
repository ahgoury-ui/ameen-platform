/** Every request comes through here: which endpoint it is for, what happens around it, and how it is answered when it fails. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WebChannel } from '@ameen/channels';
import { ErrorCodes, TELEMETRY_ATTRIBUTES, toPlatformError, withTenant, type IdGenerator, type TelemetryPort, type Tenant } from '@ameen/kernel';
import { errorFields, type Log } from '../log.js';
import { ADMIN, type Admin } from './admin.js';
import type { Api } from './api.js';
import type { Assets } from './assets.js';
import { CALL_ENDPOINTS, type CallsHttp } from './calls.js';
import { readJson } from './body.js';
import type { Arrival, Entrance, Visit } from './enter.js';
import { LISTEN_BYTES, type VoiceApi } from '../voice/index.js';
import { HttpError, isFault, sendError, sendJson, type Headers } from './reply.js';
import type { Streams } from './stream.js';
import { TRIAL_ENDPOINTS, type TrialsHttp } from './trials.js';
import { WHATSAPP_ENDPOINTS, type WhatsAppHttp } from './whatsapp.js';

export interface ListenerOptions {
  readonly entrance: Entrance;
  readonly api: Api;
  readonly admin: Admin;
  readonly whatsapp: WhatsAppHttp;
  readonly calls: CallsHttp;
  readonly trials: TrialsHttp;
  readonly assets: Assets;
  readonly voice: VoiceApi;
  readonly streams: Streams;
  readonly channel: WebChannel;
  readonly openapi: string;
  readonly ids: IdGenerator;
  readonly log: Log;
  readonly telemetry: Pick<TelemetryPort, 'histogram'>;
  readonly ready: () => Promise<boolean>;
  /** Requests that may be under way at once. */
  readonly maxInFlight: number;
  /** Of these, the most that one tenant may have. */
  readonly maxPerTenant: number;
  /** How long a body may take to arrive. Default 10 seconds. */
  readonly bodyMs?: number;
}

export interface Listener {
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** From now on `/readyz` says no. Requests are still served, because whoever sends them has not noticed yet. */
  announceStop(): void;
  /** From now on no new request is served; `/readyz` and `/livez` still answer. */
  stopAccepting(): void;
  /** Resolves when every request that is under way has been answered. */
  idle(): Promise<void>;
  inFlight(): number;
}

type Endpoint = (visit: Visit, request: IncomingMessage, response: ServerResponse, url: URL) => Promise<void>;

/** The endpoints by method and path. `openapi.json` describes exactly these; a test compares the two. */
export const ENDPOINTS = Object.freeze(['POST /v1/chat', 'POST /v1/chat/stream', 'POST /v1/chat/confirm', 'POST /v1/chat/messages', 'POST /v1/disclosure', 'GET /v1/consent', 'POST /v1/consent', 'POST /v1/voice/start', 'POST /v1/voice/listen', 'POST /v1/voice/speak', 'POST /v1/calls/code'] as const);
const PREFLIGHT: Headers = { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '600' };
const VARY: Headers = { vary: 'Origin' };

const METHODS: readonly string[] = TELEMETRY_ATTRIBUTES['http.request.method'];
const BODY_MS = 10_000;

function endpointsOf({ api, voice, streams, channel, log, bodyMs = BODY_MS }: ListenerOptions): Readonly<Record<(typeof ENDPOINTS)[number], Endpoint>> {
  const json = (run: (visit: Visit, body: unknown) => Promise<unknown>, bytes?: number, before?: (visit: Visit) => Promise<void>): Endpoint => async (visit, request, response) => {
    await before?.(visit);
    // A sound is larger than anything written, and may come over a slow line.
    const body = await readJson(request, bytes ?? visit.limits.requestBytes, bytes === undefined ? bodyMs : 2 * bodyMs);
    sendJson(response, 200, await run(visit, body), { ...visit.cors, ...VARY });
  };
  return {
    'POST /v1/chat': json(api.chat),
    'POST /v1/chat/confirm': json(api.confirm),
    'POST /v1/chat/messages': json(api.messages),
    'POST /v1/disclosure': json(api.disclosure),
    'POST /v1/consent': json(api.consentChange),
    'POST /v1/voice/start': json((visit, body) => voice.start(visit, body)),
    'POST /v1/voice/listen': json((visit, body) => voice.listen(visit, body), LISTEN_BYTES, ({ scope }) => voice.mustBeOn(scope)),
    'POST /v1/voice/speak': json((visit, body) => voice.speak(visit, body)),
    'POST /v1/calls/code': json((visit) => api.callCode(visit)),
    'GET /v1/consent': async (visit, _request, response, url) => sendJson(response, 200, await api.consentStatus(visit, url.searchParams), { ...visit.cors, ...VARY }),
    'POST /v1/chat/stream': async (visit, request, response) => {
      const events = await api.stream(visit, await readJson(request, visit.limits.requestBytes, bodyMs));
      await streams.send(response, { channel, scope: visit.scope, events, headers: { ...visit.cors, ...VARY }, onError: (error) => log('error', 'http.stream.failed', errorFields(error)) });
    },
  };
}

class Requests implements Listener {
  readonly #options: ListenerOptions;
  readonly #endpoints: ReturnType<typeof endpointsOf>;
  #accepting = true;
  #ready = true;
  #running = 0;
  /** Requests under way, by tenant. A tenant without any is not in it. */
  readonly #perTenant = new Map<string, number>();
  #waiters: (() => void)[] = [];

  constructor(options: ListenerOptions) {
    this.#options = options;
    this.#endpoints = endpointsOf(options);
  }

  handle(request: IncomingMessage, response: ServerResponse): void {
    // What goes wrong on a connection that is gone concerns nobody any more.
    request.on('error', () => undefined);
    response.on('error', () => undefined);
    const requestId = this.#options.ids.next('request');
    const url = URL.canParse(request.url ?? '', 'http://host') && (request.url ?? '').startsWith('/') && !(request.url ?? '').startsWith('//') ? new URL(request.url ?? '', 'http://host') : undefined;
    if (!url) return sendError(response, new HttpError(ErrorCodes.VALIDATION_FAILED, 400, 'bad_target'), requestId);
    if (this.#open(request, response, url)) return;
    this.#running += 1;
    void this.#serve(request, response, url, requestId).catch(() => void response.destroy()).finally(() => {
      this.#running -= 1;
      if (this.#running === 0) for (const done of this.#waiters.splice(0)) done();
    });
  }

  /** What needs no tenant and is not counted: health, the description of the API and the widget's files. */
  #open(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
    const { assets, openapi, ready } = this.#options;
    if (request.method !== 'GET') return false;
    if (url.pathname === '/livez') return sendJson(response, 200, { status: 'alive' }), true;
    if (url.pathname === '/readyz') {
      void (this.#ready ? ready().catch(() => false) : Promise.resolve(false)).then((isReady) => sendJson(response, isReady ? 200 : 503, { status: isReady ? 'ready' : 'not_ready' }));
      return true;
    }
    if (url.pathname === '/openapi.json') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=300', 'content-length': String(Buffer.byteLength(openapi)) });
      response.end(openapi);
      return true;
    }
    return this.#options.admin.open(url.pathname, response) || assets.serve(url.pathname, response);
  }

  async #serve(request: IncomingMessage, response: ServerResponse, url: URL, requestId: string): Promise<void> {
    const { log } = this.#options;
    const started = performance.now();
    let arrival: Pick<Arrival, 'tenant' | 'cors'> | undefined;
    let outcome = 'ok';
    try {
      if (!this.#accepting) throw new HttpError(ErrorCodes.UNAVAILABLE, 503, 'stopping', 1);
      if (this.#running > this.#options.maxInFlight) throw new HttpError(ErrorCodes.UNAVAILABLE, 503, 'busy', 1);
      if (this.#options.admin.owns(url.pathname)) await this.#admin(request, response, url, (tenant) => (arrival = { tenant, cors: {} }));
      else if (this.#options.whatsapp.owns(url.pathname)) await this.#provider('whatsapp', request, response, url, (tenant) => (arrival = { tenant, cors: {} }));
      else if (this.#options.calls.owns(url.pathname)) await this.#provider('calls', request, response, url, (tenant) => (arrival = { tenant, cors: {} }));
      else if (this.#options.trials.owns(url.pathname)) await this.#provider('trials', request, response, url, (tenant) => (arrival = { tenant, cors: {} }));
      else await this.#route(request, response, url, (known) => (arrival = known));
    } catch (error) {
      outcome = toPlatformError(error).code;
      if (isFault(error)) log('error', 'http.request.failed', { requestId, ...errorFields(error) });
      // A body that was not read to its end leaves the connection in no state to be used again.
      const close: Headers = request.complete && this.#accepting ? {} : { connection: 'close' };
      sendError(response, error, requestId, { ...arrival?.cors, ...VARY, ...close }, this.#options.admin.owns(url.pathname));
    }
    this.#measure(request, response, url, started, outcome, arrival?.tenant.id);
    log('debug', 'http.request', { requestId, route: `${request.method ?? ''} ${this.#knows(url) ? url.pathname : 'other'}`, outcome, tenant: arrival?.tenant.id, ms: Math.round(performance.now() - started) });
  }

  /** Which path it was is said only for the few that are the same for everybody. */
  #measure({ method = '' }: IncomingMessage, { statusCode }: ServerResponse, url: URL, started: number, outcome: string, tenant: string | undefined): void {
    const route = this.#options.admin.owns(url.pathname) ? '/admin' : this.#knows(url) ? url.pathname : 'other';
    this.#options.telemetry.histogram('http.server.request.duration', (performance.now() - started) / 1000, {
      'ameen.tenant.id': tenant, 'http.request.method': METHODS.includes(method) ? method : '_OTHER', 'http.route': route, 'http.response.status_code': statusCode, 'url.scheme': 'http', ...(statusCode >= 500 ? { 'error.type': outcome === 'ok' ? 'internal' : outcome } : {}),
    });
  }

  #knows(url: URL): boolean {
    // Which of the many it was may name something of a tenant's, and is not for a log line.
    return url.pathname === '/widget' || [...ENDPOINTS, ...WHATSAPP_ENDPOINTS, ...CALL_ENDPOINTS, ...TRIAL_ENDPOINTS].some((endpoint) => endpoint.endsWith(` ${url.pathname}`));
  }

  async #route(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: Arrival) => void): Promise<void> {
    const { entrance, assets, voice } = this.#options;
    const method = request.method ?? '';
    const arrival = await entrance.arrive(request);
    onArrival(arrival);
    if (!this.#knows(url)) throw new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_such_endpoint');
    if (method === 'GET' && url.pathname === '/widget') return assets.page(response, arrival.settings.origins, await withTenant(arrival.tenant, () => voice.isOn(arrival.scope)));
    if (method === 'OPTIONS') {
      response.writeHead(204, { ...arrival.cors, ...PREFLIGHT, ...VARY });
      response.end();
      return undefined;
    }
    const endpoint = Object.hasOwn(this.#endpoints, `${method} ${url.pathname}`) ? this.#endpoints[`${method} ${url.pathname}` as (typeof ENDPOINTS)[number]] : undefined;
    if (!endpoint) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 405, 'method_not_allowed');
    return this.#withPlace(arrival.tenant.id, async () => {
      const visit = await entrance.admit(request, arrival);
      return withTenant(arrival.tenant, () => endpoint(visit, request, response, url));
    });
  }

  /** Staff have places of their own: a tenant whose customers take every place can still be stopped. */
  async #admin(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (tenant: Tenant) => void): Promise<void> {
    const { admin } = this.#options;
    await this.#withPlace(`${ADMIN} ${request.headers.host ?? ''}`.slice(0, 280), () => admin.serve(request, response, url, ({ tenant }) => void (tenant && onArrival(tenant))));
  }

  /** Places of their own too: what the provider sends in a rush does not keep the tenant's web page from being served. */
  async #provider(which: 'whatsapp' | 'calls' | 'trials', request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (tenant: Tenant) => void): Promise<void> {
    await this.#withPlace(`${which} ${request.headers.host ?? ''}`.slice(0, 280), () => this.#options[which].serve(request, response, url, ({ tenant }) => onArrival(tenant)));
  }

  /** One of the places a tenant has. When all are taken it waits outside, and the places of others stay free. */
  async #withPlace(tenant: string, serve: () => Promise<void>): Promise<void> {
    const taken = this.#perTenant.get(tenant) ?? 0;
    if (taken >= this.#options.maxPerTenant) throw new HttpError(ErrorCodes.UNAVAILABLE, 503, 'tenant_busy', 1);
    this.#perTenant.set(tenant, taken + 1);
    try {
      await serve();
    } finally {
      const left = (this.#perTenant.get(tenant) ?? 1) - 1;
      if (left > 0) this.#perTenant.set(tenant, left);
      else this.#perTenant.delete(tenant);
    }
  }

  announceStop(): void {
    this.#ready = false;
  }

  stopAccepting(): void {
    this.#ready = false;
    this.#accepting = false;
  }

  async idle(): Promise<void> {
    if (this.#running > 0) await new Promise<void>((resolve) => void this.#waiters.push(resolve));
  }

  inFlight(): number {
    return this.#running;
  }
}

export function createListener(options: ListenerOptions): Listener {
  return new Requests(options);
}

