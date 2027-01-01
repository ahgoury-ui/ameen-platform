/**
 * Where the provider of the telephone line reaches a tenant. The host says which tenant it is, and
 * one that takes no calls is answered like a host of nobody before a byte is read; the signature
 * says that it is the provider; and nothing of a request is looked at before that. Decision 0126.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CALL_LIMITS } from '@ameen/channels';
import { ErrorCodes, isPlatformError, withTenant, type Clock } from '@ameen/kernel';
import { ANSWER_PATH, EVENT_PATH, STEP_PATH, type CallReply, type Calls, type Incoming } from '../calls/index.js';
import type { Refusals } from '../refusals.js';
import { readBytes } from './body.js';
import type { Entrance, HostArrival } from './enter.js';
import { AddressGate } from './limits.js';
import { HttpError, SAFE_HEADERS } from './reply.js';

/** `openapi.json` describes exactly these beside those of the web channel. */
export const CALL_ENDPOINTS = Object.freeze([`POST ${ANSWER_PATH}`, `POST ${STEP_PATH}`, `POST ${EVENT_PATH}`] as const);
/** Requests refused before a good signature, for whatever reason, that one address may send in a minute before it is no longer listened to. */
const FAILURES_PER_MINUTE = 20;

export interface CallsHttpOptions {
  readonly entrance: Pick<Entrance, 'arriveAtHost'>;
  readonly calls: Pick<Calls, 'settings' | 'answer' | 'step' | 'event'>;
  readonly refusals: Refusals;
  readonly clock: Clock;
  readonly bodyMs: number;
}
export interface CallsHttp {
  owns(path: string): boolean;
  serve(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: HostArrival) => void): Promise<void>;
}

function nothing(response: ServerResponse): void {
  response.writeHead(204, SAFE_HEADERS);
  response.end();
}
function said(response: ServerResponse, { type, text }: CallReply): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(200, { ...SAFE_HEADERS, 'content-type': `${type}; charset=utf-8`, 'content-length': String(Buffer.byteLength(text)) });
  response.end(text);
}
export function createCallsHttp({ entrance, calls, refusals, clock, bodyMs }: CallsHttpOptions): CallsHttp {
  const failures = new AddressGate({ now: () => clock.now(), perMinute: FAILURES_PER_MINUTE });
  const answered = async ({ scope }: HostArrival, url: URL, incoming: Incoming): Promise<CallReply | undefined> => {
    if (url.pathname === ANSWER_PATH) return calls.answer(scope, incoming);
    if (url.pathname === STEP_PATH) return calls.step(scope, incoming, url.searchParams.get('n'));
    return calls.event(scope, incoming);
  };
  async function take(arrival: HostArrival, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const { scope, address, host } = arrival;
    const name = `${scope.tenantId} ${address}`;
    if (failures.over(name)) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'signatures_failed', 60);
    const refused = (reason: unknown): void => refusals.note(scope, 'call.request.refused', address, { reason: String(reason ?? 'unreadable') });
    let bytes: Uint8Array;
    try {
      if (request.method !== 'POST') throw new HttpError(ErrorCodes.VALIDATION_FAILED, 405, 'method_not_allowed');
      if (Number(request.headers['content-length'] ?? 0) > CALL_LIMITS.noticeBytes) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 413, 'body_too_large');
      bytes = await readBytes(request, CALL_LIMITS.noticeBytes, bodyMs);
    } catch (error) {
      // Nobody has shown yet that they are the provider: it counts like a wrong signature.
      if (error instanceof HttpError) {
        failures.hit(name);
        refused(error.details?.['reason']);
      }
      throw error;
    }
    try {
      const script = await answered(arrival, url, { host, bytes, headers: request.headers });
      if (script === undefined) nothing(response);
      else said(response, script);
    } catch (error) {
      const isUnsigned = isPlatformError(error) && error.code === ErrorCodes.UNAUTHENTICATED;
      if (isUnsigned) failures.hit(name);
      if (isUnsigned || (isPlatformError(error) && error.code === ErrorCodes.FORBIDDEN)) refused(error.details?.['reason']);
      throw error;
    }
  }
  return {
    owns: (path) => CALL_ENDPOINTS.some((one) => one.endsWith(` ${path}`)),
    async serve(request, response, url, onArrival) {
      const arrival = await entrance.arriveAtHost(request, { few: true, serves: async (scope) => (await calls.settings.current(scope)) !== undefined });
      onArrival(arrival);
      await withTenant(arrival.tenant, () => take(arrival, request, response, url));
    },
  };
}
