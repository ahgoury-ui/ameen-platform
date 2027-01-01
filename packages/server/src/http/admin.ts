/**
 * Everything under `/admin`: the console's files, the sign-in of staff, and the admin API. The host
 * name says which tenant it is about, or that it is the platform's own; the token says who asks.
 * What they may do is decided by the control plane, for each request, from its one table.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Download, type ControlPlane } from '@ameen/control-plane';
import { ErrorCodes, isPlatformError, isoTimestamp, withTenant, type AuditLedgerPort, type Clock, type InboundCredential, type JsonValue, type Principal } from '@ameen/kernel';
import { errorFields, type Log } from '../log.js';
import type { Failures } from '../modules.js';
import type { Refusals } from '../refusals.js';
import { readJson } from './body.js';
import type { ConsoleAssets } from './console-assets.js';
import type { Entrance, StaffArrival } from './enter.js';
import { sendFile } from './file.js';
import { HttpError, SAFE_HEADERS, sendJson } from './reply.js';
import { CALLBACK, originOf, type SignIn } from './sign-in.js';

export const ADMIN = '/admin';
const API = '/admin/api';
/** A page of another site cannot add this header without asking first, and is told no. */
export const CONSOLE_HEADER = 'x-ameen-console';

export interface AdminOptions {
  readonly entrance: Entrance;
  readonly controlPlane: ControlPlane;
  readonly signIn: SignIn;
  readonly assets: ConsoleAssets;
  readonly description: string;
  readonly refusals: Refusals;
  /** For the record of who signed in and out. */
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Clock;
  readonly failures: Failures;
  readonly log: Log;
  readonly bodyMs: number;
  readonly production: boolean;
}

export interface Admin {
  /** Whether a path belongs here. */
  owns(path: string): boolean;
  /** Files that are the same for everybody. */
  open(path: string, response: ServerResponse): boolean;
  serve(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: StaffArrival) => void): Promise<void>;
}

function redirect(response: ServerResponse, status: 302 | 303, location: string, cookies: readonly string[]): void {
  response.writeHead(status, { ...SAFE_HEADERS, location, 'set-cookie': [...cookies], 'content-length': '0' });
  response.end();
}

/** The values of a query by name. A name given twice is refused, rather than one of the two being picked. */
function queryOf(url: URL): Record<string, string> {
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of url.searchParams) {
    if (Object.hasOwn(values, name)) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 400, 'query_repeated');
    values[name] = value;
  }
  return { ...values };
}

/** The console's own page is the only one whose cookie counts. */
function fromOwnPage(request: IncomingMessage, { host }: StaffArrival, production: boolean): boolean {
  const { origin } = request.headers;
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  if (origin !== undefined && origin !== originOf(host, production)) return false;
  return request.headers[CONSOLE_HEADER] === '1' && (request.method === 'GET' || origin !== undefined);
}

async function callApi(options: AdminOptions, request: IncomingMessage, arrival: StaffArrival, url: URL): Promise<JsonValue | Download> {
  const { entrance, controlPlane, signIn, refusals, bodyMs } = options;
  const { credential, ambient } = await signIn.credentialOf(arrival, request);
  if (ambient && !fromOwnPage(request, arrival, options.production)) {
    refusals.note(arrival.scope, 'server.request.refused', arrival.address, { reason: 'not_from_the_console' });
    throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_from_the_console');
  }
  const by = await entrance.admitStaff(arrival, credential);
  const [method, path] = [request.method ?? '', url.pathname.slice(API.length)];
  // Nothing of the body is read before the caller is known, and how much is read depends on what they ask for.
  const input = method === 'GET' ? queryOf(url) : await readJson(request, controlPlane.bodyLimit(arrival.level, method, path), bodyMs);
  const work = (): Promise<JsonValue | Download> => controlPlane.handle({ level: arrival.level, method, path, input, scope: arrival.scope, by });
  if (arrival.tenant === undefined) return work();
  return withTenant(arrival.tenant, work).catch((error: unknown) => {
    // What the role of somebody does not allow is on record already; that a trial may not is known here alone.
    if (whyOf(error) === 'trial') refusals.note(arrival.scope, 'server.request.refused', arrival.address, { reason: 'trial' });
    throw error;
  });
}

/**
 * Who signed in to the console, and who signed out, on the tenant's own record. A ledger that takes
 * nothing does not keep staff out: they are the ones who put it right. It is said in the log, and counted.
 */
function signInRecords({ ledger, clock, failures, log, entrance }: AdminOptions) {
  return async (type: 'server.staff.signed_in' | 'server.staff.signed_out', arrival: StaffArrival, act: (check: (credential: InboundCredential) => Promise<Principal>) => Promise<readonly string[]>): Promise<readonly string[]> => {
    let who: Principal | undefined;
    const cookies = await act(async (credential) => (who = await entrance.admitStaff(arrival, credential)));
    if (who === undefined) return cookies;
    try {
      await ledger.append(arrival.scope, { type, actor: { kind: who.kind, id: who.id }, subject: 'console', data: {}, occurredAt: isoTimestamp(clock) });
    } catch (error) {
      failures.signIns += 1;
      log('error', 'console.sign_in.unrecorded', { tenant: arrival.scope.tenantId, ...errorFields(error) });
    }
    return cookies;
  };
}
/** Why a sign-in failed, as a code. */
function whyOf(error: unknown): string {
  if (!isPlatformError(error)) return ErrorCodes.INTERNAL;
  const reason = error.details?.['reason'];
  return typeof reason === 'string' && /^[a-z0-9_]{1,64}$/.test(reason) ? reason : error.code;
}

export function createAdmin(options: AdminOptions): Admin {
  const { entrance, signIn, assets, description, log, refusals } = options;
  const recorded = signInRecords(options);

  async function session(request: IncomingMessage, response: ServerResponse, url: URL, arrival: StaffArrival): Promise<void> {
    const at = `${request.method ?? ''} ${url.pathname}`;
    if (at === 'GET /admin/session') return sendJson(response, 200, { level: arrival.level, ...(arrival.tenant ? { tenantId: arrival.tenant.id, displayName: arrival.tenant.displayName } : {}), signIn: [...(await signIn.offered(arrival))] });
    if (at === 'GET /admin/session/start') {
      const { location, cookies } = await signIn.begin(arrival, url.searchParams.get('issuer') ?? undefined);
      return redirect(response, 302, location, cookies);
    }
    if (at === `GET ${CALLBACK}`) {
      try {
        const cookies = await recorded('server.staff.signed_in', arrival, (check) => signIn.finish(arrival, request, url.searchParams, check));
        return redirect(response, 303, ADMIN, cookies);
      } catch (error) {
        log('warn', 'console.sign_in.failed', { tenant: arrival.scope.tenantId, ...errorFields(error) });
        refusals.note(arrival.scope, 'server.staff.sign_in_failed', arrival.address, { reason: whyOf(error) });
        // Why is for the log. The code that came with the address is gone from it. One reason the page is told: an answer to a sign-in
        // that this browser no longer has open, as after going back and signing in once more. Nobody is signed in then, and the page says so.
        return redirect(response, 303, `${ADMIN}?sign-in=${whyOf(error) === 'state_mismatch' ? 'stale' : 'failed'}`, signIn.forget(arrival));
      }
    }
    if (at === 'POST /admin/session/end') {
      if (!fromOwnPage(request, arrival, options.production)) throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_from_the_console');
      const cookies = await recorded('server.staff.signed_out', arrival, (check) => signIn.end(arrival, request, check));
      response.writeHead(204, { ...SAFE_HEADERS, 'set-cookie': [...cookies] });
      response.end();
      return undefined;
    }
    throw new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_such_endpoint');
  }

  return Object.freeze({
    owns: (path) => path === ADMIN || path.startsWith(`${ADMIN}/`),
    open(path, response) {
      if (path !== '/admin/openapi.json') return assets.serve(path, response);
      response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', 'content-length': String(Buffer.byteLength(description)) });
      response.end(description);
      return true;
    },
    async serve(request, response, url, onArrival) {
      const arrival = await entrance.arriveForStaff(request);
      onArrival(arrival);
      if (url.pathname.startsWith(`${API}/`)) {
        const answer = await callApi(options, request, arrival, url);
        return answer instanceof Download ? sendFile(response, answer) : sendJson(response, 200, answer);
      }
      if (url.pathname === '/admin/session' || url.pathname.startsWith('/admin/session/')) return session(request, response, url, arrival);
      if (request.method === 'GET' && (url.pathname === ADMIN || url.pathname === `${ADMIN}/`)) return assets.page(response);
      throw new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_such_endpoint');
    },
  } satisfies Admin);
}
