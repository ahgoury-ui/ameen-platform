/** Answers of the public API: JSON with the headers every answer has, and errors in governed words. */
import type { ServerResponse } from 'node:http';
import { ErrorCodes, PlatformError, isPlatformError, toPlatformError, type ErrorCode } from '@ameen/kernel';

/** Statuses of requests whose body was not taken. */
export const BODY_STATUSES: readonly number[] = Object.freeze([408, 413, 415]);
/** Every status an error can be answered with. `openapi.json` describes these; a test compares the two. */
export const ERROR_STATUSES = Object.freeze([400, 401, 403, 404, 405, 408, 409, 413, 415, 429, 500, 503, 504] as const);
type ErrorStatus = (typeof ERROR_STATUSES)[number];

const STATUS: Readonly<Partial<Record<ErrorCode, ErrorStatus>>> = {
  tenant_missing: 404, not_found: 404, validation_failed: 400, conflict: 409, unauthenticated: 401, forbidden: 403, tenant_scope_violation: 403, policy_denied: 403,
  consent_missing: 403, confirmation_invalid: 409, confirmation_required: 409, rate_limited: 429, budget_exhausted: 429, unavailable: 503, timeout: 504,
};

/** For every answer: nothing is kept, guessed at or passed on. */
export const SAFE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'cross-origin-resource-policy': 'same-origin',
});

export type Headers = Readonly<Record<string, string>>;

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Headers = {}): void {
  if (response.headersSent || response.destroyed) return;
  const text = JSON.stringify(body);
  response.writeHead(status, { ...SAFE_HEADERS, 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(text)), ...headers });
  response.end(text);
}

/** An error that names its own status or how long to wait, for the few cases the code does not say. */
export class HttpError extends PlatformError {
  readonly status: ErrorStatus;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: ErrorCode, status: ErrorStatus, reason: string, retryAfterSeconds?: number) {
    super(code, `request refused: ${reason}`, { details: { reason } });
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Refusals whose reason helps staff to do it right. It names settings and limits; of anything else the answer has the governed words only. */
const EXPLAINED: readonly ErrorCode[] = [ErrorCodes.VALIDATION_FAILED, ErrorCodes.CONFLICT];

/** Reasons that a page of ours has words of its own for, in the language of the reader. */
const NAMED: ReadonlySet<unknown> = new Set(['file_being_made', 'effect_missing', 'case_taken', 'case_ended', 'case_not_taken', 'case_too_many', 'case_no_room', 'suggestion_unknown', 'note_has_card_number', 'note_has_secret', 'note_invalid']);

/** `requestId` is how a caller and the operator talk about the same request. `forStaff`: the admin API also says what was wrong with a request. */
export function sendError(response: ServerResponse, error: unknown, requestId: string, headers: Headers = {}, forStaff = false): void {
  // Too many calls inside the store are an outage of the moment, not the caller's doing.
  const known = toPlatformError(error);
  const status = known instanceof HttpError ? known.status : (STATUS[known.code] ?? 500);
  const wait = known instanceof HttpError ? known.retryAfterSeconds : undefined;
  const retry = wait ?? (status === 503 ? 1 : status === 429 ? 60 : undefined);
  sendJson(response, status, { error: { ...known.toPublic(), ...(forStaff && EXPLAINED.includes(known.code) ? { detail: known.message.slice(0, 1000), ...(NAMED.has(known.details?.['reason']) ? { reason: known.details?.['reason'] } : {}) } : {}) }, requestId }, { ...headers, ...(retry === undefined ? {} : { 'retry-after': String(retry) }) });
}

/** Whether an error is the platform's own fault, and so worth a line in the log. */
export const isFault = (error: unknown): boolean => !isPlatformError(error) || error.code === ErrorCodes.INTERNAL || error.code === ErrorCodes.INTEGRITY_FAILED || error.code === ErrorCodes.TENANT_SCOPE_VIOLATION;
