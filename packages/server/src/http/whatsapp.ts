/**
 * Where the provider of WhatsApp reaches a tenant, and where a customer signs in for a conversation
 * there. The host says which tenant it is; the signature over the bytes says that it is the
 * provider; and nothing is read before that. Decision 0124.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Outbound } from '@ameen/action-gateway';
import { LIMITS, SIGNATURE_HEADER } from '@ameen/channels';
import { decodeToken, type Identity, type IssuerConfig } from '@ameen/identity';
import { ErrorCodes, SecretValue, isPlatformError, withTenant, type Clock, type CryptoRegistry, type JsonObject } from '@ameen/kernel';
import { errorFields, type Log } from '../log.js';
import type { Refusals } from '../refusals.js';
import { SIGN_IN_PATH, WEBHOOK, type WhatsApp } from '../whatsapp/index.js';
import { readBytes } from './body.js';
import type { Entrance, HostArrival } from './enter.js';
import { AddressGate } from './limits.js';
import { askPage, digitsPage, overPage } from './line-pages.js';
import { HttpError, SAFE_HEADERS } from './reply.js';
import { askedAt, cookiesOf, exchange, isSecureHost, originOf, type Flow } from './sign-in.js';

const CALLBACK = '/v1/whatsapp/callback';
/** `openapi.json` describes exactly these beside those of the web channel. */
export const WHATSAPP_ENDPOINTS = Object.freeze([`GET ${WEBHOOK}`, `POST ${WEBHOOK}`, `GET ${SIGN_IN_PATH}`, `POST ${SIGN_IN_PATH}`, `GET ${CALLBACK}`] as const);

/** Notices without a good signature that one address may send in a minute before it is no longer listened to. */
const FAILURES_PER_MINUTE = 20;
const FORM_BYTES = 4096;
const FLOW_SECONDS = 600;

export interface WhatsAppHttpOptions {
  readonly entrance: Pick<Entrance, 'arriveAtHost'>;
  readonly whatsapp: Pick<WhatsApp, 'settings' | 'take' | 'challenge' | 'signing'>;
  readonly identity: Pick<Identity, 'customerSignInIssuers' | 'authenticate'>;
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly refusals: Refusals;
  readonly crypto: CryptoRegistry;
  readonly clock: Clock;
  readonly log: Log;
  readonly bodyMs: number;
  readonly production: boolean;
}
export interface WhatsAppHttp {
  owns(path: string): boolean;
  serve(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: HostArrival) => void): Promise<void>;
}

function plain(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { ...SAFE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'content-length': String(Buffer.byteLength(text)) });
  response.end(text);
}

function webhookOf({ whatsapp, refusals, clock, bodyMs }: WhatsAppHttpOptions) {
  const failures = new AddressGate({ now: () => clock.now(), perMinute: FAILURES_PER_MINUTE });
  const refused = ({ scope, address }: HostArrival, reason: string, more: JsonObject = {}): void => refusals.note(scope, 'whatsapp.request.refused', address, { reason, ...more });
  const nameOf = ({ scope, address }: HostArrival): string => `${scope.tenantId} ${address}`;
  const guard = (arrival: HostArrival): void => {
    if (failures.over(nameOf(arrival))) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'signatures_failed', 60);
  };
  return {
    async ask(arrival: HostArrival, response: ServerResponse, url: URL): Promise<void> {
      guard(arrival);
      const challenge = await whatsapp.challenge(arrival.scope, url.searchParams);
      if (challenge !== undefined) return plain(response, 200, challenge);
      failures.hit(nameOf(arrival));
      refused(arrival, 'webhook_word');
      throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'webhook_word');
    },
    async take(arrival: HostArrival, request: IncomingMessage, response: ServerResponse): Promise<void> {
      guard(arrival);
      if (Number(request.headers['content-length'] ?? 0) > LIMITS.noticeBytes) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 413, 'body_too_large');
      const bytes = await readBytes(request, LIMITS.noticeBytes, bodyMs);
      const signature = request.headers[SIGNATURE_HEADER];
      try {
        const { foreign, lost, over } = await whatsapp.take(arrival.scope, arrival.host, bytes, typeof signature === 'string' ? signature : undefined);
        if (foreign > 0) refused(arrival, 'number_of_another', { count: foreign });
        if (lost > 0) refused(arrival, 'message_unreadable', { count: lost });
        if (over > 0) refused(arrival, 'line_over_limit', { count: over });
      } catch (error) {
        if (isPlatformError(error) && error.code === ErrorCodes.UNAUTHENTICATED) {
          failures.hit(nameOf(arrival));
          refused(arrival, 'signature');
        }
        // A person who is being erased: the provider sends it again.
        if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) throw new HttpError(ErrorCodes.UNAVAILABLE, 503, 'try_again', 5);
        throw error;
      }
      plain(response, 200, '');
    },
  };
}

/** The way through the tenant's identity provider, for the one conversation the link was made for. */
function signInOf(options: WhatsAppHttpOptions) {
  const { whatsapp: { signing }, identity, outbound, crypto, production, log, refusals } = options;
  const random = (): string => Buffer.from(crypto.randomBytes(32)).toString('base64url');
  const cookie = (host: string, value: string, seconds: number): string => `${isSecureHost(host, production) ? '__Host-' : ''}ameen_line=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${isSecureHost(host, production) ? '; Secure' : ''}`;
  const cookieOf = (request: IncomingMessage, host: string): string => cookiesOf(request).get(`${isSecureHost(host, production) ? '__Host-' : ''}ameen_line`) ?? '';
  const callbackOf = (host: string): string => `${originOf(host, production)}${CALLBACK}`;
  const configOf = async ({ scope }: HostArrival, issuer: string): Promise<IssuerConfig | undefined> => (await identity.customerSignInIssuers(scope)).find((one) => one.issuer === issuer);
  async function finish(arrival: HostArrival, code: string, query: URLSearchParams): Promise<{ readonly digits: string; readonly locale: string } | undefined> {
    const { scope, host } = arrival;
    const found = await signing.open(scope, code);
    const flow = found?.link.flow as unknown as Flow | undefined;
    const [answer, state, from] = [query.get('code') ?? '', query.get('state'), query.get('iss')];
    // Without the link this browser began with it is somebody else's sign-in, sent here.
    if (!found || !flow || state !== flow.state || answer === '' || answer.length > 4096 || (from !== null && from !== flow.issuer)) return undefined;
    const config = await configOf(arrival, flow.issuer);
    if (!config?.signIn) return undefined;
    const token = await exchange({ outbound }, scope.tenantId, config.signIn, { code: answer, redirect_uri: callbackOf(host), code_verifier: flow.verifier });
    const { claims } = decodeToken(token);
    if (claims['iss'] !== flow.issuer || claims['nonce'] !== flow.nonce) return undefined;
    const who = await identity.authenticate(scope, { kind: 'bearer', token: new SecretValue(token) });
    if (who.kind !== 'customer' || who.authLevel === 'anonymous') return undefined;
    const name = claims['name'];
    const digits = await signing.arrive(scope, code, who, typeof name === 'string' && name.trim() !== '' && name.length <= 200 ? name.trim() : undefined);
    return digits === undefined ? undefined : { digits, locale: found.person.locale };
  }

  return {
    async show(arrival: HostArrival, response: ServerResponse, url: URL): Promise<void> {
      const code = url.searchParams.get('code') ?? '';
      const found = await signing.open(arrival.scope, code);
      const issuers = (await identity.customerSignInIssuers(arrival.scope)).flatMap(({ issuer, signIn }) => (signIn ? [{ issuer, origin: new URL(signIn.authorizationEndpoint).origin }] : []));
      if (!found || issuers.length === 0) return overPage(response);
      const { locale, to: { number } } = found.person;
      return askPage(response, { locale, code, action: SIGN_IN_PATH, issuers, ...(number === undefined ? {} : { ending: number.slice(-2) }) });
    },
    async begin(arrival: HostArrival, request: IncomingMessage, response: ServerResponse): Promise<void> {
      const { origin } = request.headers;
      const site = request.headers['sec-fetch-site'];
      if ((origin !== undefined && origin !== 'null' && origin !== originOf(arrival.host, production)) || (site !== undefined && site !== 'same-origin')) throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_from_the_page');
      const form = new URLSearchParams(new TextDecoder().decode(await readBytes(request, FORM_BYTES, options.bodyMs)));
      const [code, issuer] = [form.get('code') ?? '', form.get('issuer') ?? ''];
      const config = await configOf(arrival, issuer);
      const flow: Flow = { state: random(), nonce: random(), verifier: random(), issuer };
      if (!config?.signIn || !(await signing.leave(arrival.scope, code, { ...flow }))) return overPage(response);
      const location = askedAt(config.signIn, flow, callbackOf(arrival.host), arrival.scope.tenantId, crypto.hash('sha-256', flow.verifier).value);
      response.writeHead(303, { ...SAFE_HEADERS, location, 'set-cookie': cookie(arrival.host, code, FLOW_SECONDS), 'content-length': '0' });
      response.end();
    },
    async back(arrival: HostArrival, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
      const forget = [cookie(arrival.host, '', 0)];
      const done = await finish(arrival, cookieOf(request, arrival.host), url.searchParams).catch((error: unknown) => {
        log('warn', 'whatsapp.sign_in.failed', { tenant: arrival.scope.tenantId, ...errorFields(error) });
        return undefined;
      });
      if (done) return digitsPage(response, done.locale, done.digits, forget);
      refusals.note(arrival.scope, 'whatsapp.sign_in.refused', arrival.address, { reason: 'page' });
      return overPage(response, forget);
    },
  };
}

export function createWhatsAppHttp(options: WhatsAppHttpOptions): WhatsAppHttp {
  const [webhook, signIn] = [webhookOf(options), signInOf(options)];
  return {
    owns: (path) => path.startsWith('/v1/whatsapp/'),
    async serve(request, response, url, onArrival) {
      const at = `${request.method ?? ''} ${url.pathname}` as (typeof WHATSAPP_ENDPOINTS)[number];
      if (!WHATSAPP_ENDPOINTS.some((one) => one.endsWith(` ${url.pathname}`))) throw new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_such_endpoint');
      if (!WHATSAPP_ENDPOINTS.includes(at)) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 405, 'method_not_allowed');
      const arrival = await options.entrance.arriveAtHost(request, url.pathname === WEBHOOK ? { few: true, serves: async (scope) => (await options.whatsapp.settings.current(scope)) !== undefined } : { few: false });
      onArrival(arrival);
      await withTenant(arrival.tenant, () => {
        switch (at) {
          case 'GET /v1/whatsapp/webhook': return webhook.ask(arrival, response, url);
          case 'POST /v1/whatsapp/webhook': return webhook.take(arrival, request, response);
          case 'GET /v1/whatsapp/sign-in': return signIn.show(arrival, response, url);
          case 'POST /v1/whatsapp/sign-in': return signIn.begin(arrival, request, response);
          default: return signIn.back(arrival, request, response, url);
        }
      });
    },
  };
}
