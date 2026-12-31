/**
 * How staff sign in to the console: the authorization code flow with PKCE, carried out by the
 * server. The browser is sent to the token issuer and comes back with a code; the server exchanges
 * the code and keeps the identity token in a cookie no script can read. That token is checked again
 * on every request, exactly like one in an `Authorization` header, so there is no second kind of
 * session and nothing about one is stored, except which tokens were signed out.
 */
import type { IncomingMessage } from 'node:http';
import type { Outbound } from '@ameen/action-gateway';
import { decodeToken, type Identity, type IssuerConfig, type IssuerSignIn } from '@ameen/identity';
import { ErrorCodes, PlatformError, SecretValue, type Clock, type CryptoRegistry, type InboundCredential, type Principal, type StoragePort, type TenantScope } from '@ameen/kernel';
import { RESERVED_TENANT } from '../platform-log.js';
import type { StaffArrival } from './enter.js';
import { HttpError } from './reply.js';

const ENDED = 'server.sessions.ended';
/** A browser keeps no larger cookie. */
const MAX_TOKEN = 3800;
const FLOW_SECONDS = 600;
/** For a token that does not say when it ends. */
const LONGEST_MS = 32 * 86_400_000;
const MAX_REPLY = 65_536;
export const CALLBACK = '/admin/session/callback';

export interface SignInOptions {
  readonly identity: Pick<Identity, 'signInIssuers'>;
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: CryptoRegistry;
  readonly clock: Clock;
  readonly production: boolean;
}

/** What is remembered in the browser between leaving for the issuer and coming back. */
export interface Flow {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly issuer: string;
}

export interface SignIn {
  /** The names of the issuers whose staff can sign in here. */
  offered(arrival: StaffArrival): Promise<readonly string[]>;
  begin(arrival: StaffArrival, issuer: string | undefined): Promise<{ readonly location: string; readonly cookies: readonly string[] }>;
  /** Exchanges the code. `check` signs the token's holder in as on every request. */
  finish(arrival: StaffArrival, request: IncomingMessage, query: URLSearchParams, check: (credential: InboundCredential) => Promise<Principal>): Promise<readonly string[]>;
  /** The credential of a request, and whether the browser added it by itself. */
  credentialOf(arrival: StaffArrival, request: IncomingMessage): Promise<{ readonly credential: InboundCredential; readonly ambient: boolean }>;
  /** Ends the sign-in of this browser's cookie, wherever its token was copied to. `check` as in `finish`: a token that signs nobody in is not remembered. */
  end(arrival: StaffArrival, request: IncomingMessage, check: (credential: InboundCredential) => Promise<Principal>): Promise<readonly string[]>;
  /** Cookies that make a browser forget a sign-in that did not come to its end. */
  forget(arrival: StaffArrival): readonly string[];
}

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const refused = (reason: string): HttpError => new HttpError(ErrorCodes.UNAUTHENTICATED, 401, reason);

function decodeFlow(text: string | undefined): Flow | undefined {
  try {
    const value = JSON.parse(Buffer.from(text ?? '', 'base64url').toString('utf8')) as Flow;
    return [value.state, value.nonce, value.verifier, value.issuer].every((item) => typeof item === 'string' && item !== '') ? value : undefined;
  } catch {
    return undefined;
  }
}

export function cookiesOf(request: IncomingMessage): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    // The first of two with one name counts: the browser puts the one with the longest path there, and ours has no other.
    if (at > 0 && !found.has(part.slice(0, at).trim())) found.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return found;
}

/**
 * What of a token is the same however it is written: the part that is signed. The signature is not,
 * because some algorithms accept a second one for the same content that anybody can work out from the first.
 */
function signedPart(token: string): string | undefined {
  try {
    return decodeToken(token).signingInput;
  } catch {
    return undefined;
  }
}

/** Where a browser finds this host: the `Origin` of the console's own pages. */
export const originOf = (host: string, production: boolean): string => new URL(`${isSecureHost(host, production) ? 'https' : 'http'}://${host}`).origin;

/** Only on this machine may it be plain http, and never in production. */
export function isSecureHost(host: string, production: boolean): boolean {
  const { hostname } = new URL(`http://${host}`);
  return production || !(hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1');
}

/** The names and the attributes of the two cookies. `__Host-` keeps a neighbouring subdomain from setting them. */
function cookieJar(production: boolean) {
  const name = (arrival: StaffArrival, which: 'session' | 'flow'): string => `${isSecureHost(arrival.host, production) ? '__Host-' : ''}ameen_console_${which}`;
  const write = (arrival: StaffArrival, which: 'session' | 'flow', value: string, seconds: number): string =>
    `${name(arrival, which)}=${value}; Path=/; HttpOnly; SameSite=${which === 'session' ? 'Strict' : 'Lax'}; Max-Age=${Math.max(0, Math.floor(seconds))}${isSecureHost(arrival.host, production) ? '; Secure' : ''}`;
  return { name, write };
}

/** The issuer answers with JSON; whatever else it says stays here. */
export async function exchange({ outbound }: Pick<SignInOptions, 'outbound'>, tenantId: string, { tokenEndpoint, clientId }: IssuerSignIn, form: Readonly<Record<string, string>>): Promise<string> {
  const pinned = await outbound.check(tenantId, tokenEndpoint);
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, ...form }).toString();
  const reply = await outbound.send(pinned, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, maxResponseBytes: MAX_REPLY, timeoutMs: 10_000 });
  if (reply.status !== 200) throw refused('code_not_accepted');
  let token: unknown;
  try {
    token = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reply.body)) as { id_token?: unknown }).id_token;
  } catch {
    token = undefined;
  }
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){2}$/.test(token)) throw refused('no_identity_token');
  if (token.length > MAX_TOKEN) throw refused('identity_token_too_large');
  return token;
}

/** The sign-ins that were ended before their token ran out. */
function endedList({ storage, crypto, clock }: SignInOptions) {
  const digest = (text: string): string => crypto.hash('sha-256', text).value;
  return {
    async has(scope: TenantScope, token: string): Promise<boolean> {
      const signed = signedPart(token);
      return signed !== undefined && (await storage.kv.get(scope, ENDED, digest(signed))) !== undefined;
    },
    async add(scope: TenantScope, signed: string, expiresAt: string | undefined): Promise<void> {
      const left = Date.parse(expiresAt ?? '') - clock.now();
      // For as long as the token itself would be good. Only a digest: the token is stored nowhere.
      await storage.kv.set(scope, ENDED, digest(signed), true, { ttlMs: Number.isFinite(left) ? Math.max(1, left) : LONGEST_MS });
    },
  };
}

/** Where the browser is sent to sign in, and what it asks for there. */
export function askedAt(signIn: IssuerSignIn, flow: Flow, callback: string, tenantId: string, challenge: string): string {
  const url = new URL(signIn.authorizationEndpoint);
  const wanted: Record<string, string> = { response_type: 'code', client_id: signIn.clientId, redirect_uri: callback, scope: signIn.scope ?? 'openid', state: flow.state, nonce: flow.nonce, code_challenge: challenge, code_challenge_method: 'S256' };
  if (signIn.tenantParameter !== undefined) wanted[signIn.tenantParameter] = tenantId;
  for (const [name, value] of Object.entries(wanted)) url.searchParams.set(name, value);
  return url.href;
}

export function createSignIn(options: SignInOptions): SignIn {
  const { identity, crypto, clock, production } = options;
  const ended = endedList(options);
  const jar = cookieJar(production);
  const random = (): string => Buffer.from(crypto.randomBytes(32)).toString('base64url');
  const digest = (text: string): string => crypto.hash('sha-256', text).value;
  const issuersOf = async ({ level, scope }: StaffArrival): Promise<readonly IssuerConfig[]> => identity.signInIssuers(level === 'platform' ? undefined : scope);
  const callbackOf = ({ host }: StaffArrival): string => `${originOf(host, production)}${CALLBACK}`;

  return Object.freeze({
    offered: async (arrival) => (await issuersOf(arrival)).map(({ issuer }) => issuer),
    async begin(arrival, asked) {
      const issuers = await issuersOf(arrival);
      const chosen = asked === undefined ? issuers[0] : issuers.find(({ issuer }) => issuer === asked);
      if (!chosen?.signIn) throw new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_sign_in');
      const { signIn } = chosen;
      const flow: Flow = { state: random(), nonce: random(), verifier: random(), issuer: chosen.issuer };
      const location = askedAt(signIn, flow, callbackOf(arrival), arrival.scope.tenantId, digest(flow.verifier));
      return { location, cookies: [jar.write(arrival, 'flow', encode(flow), FLOW_SECONDS)] };
    },
    async finish(arrival, request, query, check) {
      const flow = decodeFlow(cookiesOf(request).get(jar.name(arrival, 'flow')));
      const [code, state, from] = [query.get('code'), query.get('state'), query.get('iss')];
      // Without the state of this browser it is somebody else's sign-in, sent here as a link.
      if (!flow || state !== flow.state) throw refused('state_mismatch');
      if (code === null || code === '' || code.length > 4096 || (from !== null && from !== flow.issuer)) throw refused('sign_in_refused');
      const config = (await issuersOf(arrival)).find(({ issuer }) => issuer === flow.issuer);
      if (!config?.signIn) throw refused('issuer_gone');
      // The operator's own issuers are reached as the operator; an address a tenant named, as that tenant.
      const operators = (await identity.signInIssuers(undefined)).some(({ issuer }) => issuer === flow.issuer);
      const token = await exchange(options, operators ? RESERVED_TENANT : arrival.scope.tenantId, config.signIn, { code, redirect_uri: callbackOf(arrival), code_verifier: flow.verifier });
      const { claims } = decodeToken(token);
      if (claims['iss'] !== flow.issuer || claims['nonce'] !== flow.nonce) throw refused('token_not_for_this_sign_in');
      const principal = await check({ kind: 'bearer', token: new SecretValue(token) });
      const left = (Date.parse(principal.expiresAt ?? '') - clock.now()) / 1000;
      return [jar.write(arrival, 'session', token, Number.isFinite(left) ? left : FLOW_SECONDS), jar.write(arrival, 'flow', '', 0)];
    },
    async credentialOf(arrival, request) {
      const header = request.headers.authorization;
      const own = header === undefined ? cookiesOf(request).get(jar.name(arrival, 'session')) : /^Bearer ([\x21-\x7e]+)$/i.exec(header)?.[1];
      if (own === undefined || own === '') throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'server: nobody is signed in');
      if (await ended.has(arrival.scope, own)) throw refused('signed_out');
      return { credential: { kind: 'bearer', token: new SecretValue(own) }, ambient: header === undefined };
    },
    async end(arrival, request, check) {
      const token = cookiesOf(request).get(jar.name(arrival, 'session'));
      const signed = token === undefined ? undefined : signedPart(token);
      if (token === undefined || signed === undefined || (await ended.has(arrival.scope, token))) return this.forget(arrival);
      try {
        await ended.add(arrival.scope, signed, (await check({ kind: 'bearer', token: new SecretValue(token) })).expiresAt);
      } catch (error) {
        // One that signs nobody in needs no ending. When that cannot be found out, nobody is told that it was ended.
        if (!(error instanceof PlatformError) || (error.code !== ErrorCodes.UNAUTHENTICATED && error.code !== ErrorCodes.FORBIDDEN)) throw error;
      }
      return this.forget(arrival);
    },
    forget: (arrival) => [jar.write(arrival, 'session', '', 0), jar.write(arrival, 'flow', '', 0)],
  } satisfies SignIn);
}
