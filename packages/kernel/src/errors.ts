/**
 * Errors with stable codes. The code and the governed public message are the only parts that may
 * leave the process; the internal message, the details and the cause stay in logs and audit records.
 */

/** Stored in receipts, logs and client code: a value never changes or is reused. Pinned by a test. */
export const ErrorCodes = Object.freeze({
  TENANT_MISSING: 'tenant_missing',
  TENANT_SCOPE_VIOLATION: 'tenant_scope_violation',
  VALIDATION_FAILED: 'validation_failed',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  UNAUTHENTICATED: 'unauthenticated',
  FORBIDDEN: 'forbidden',
  POLICY_DENIED: 'policy_denied',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  CONFIRMATION_INVALID: 'confirmation_invalid',
  BINDING_MISSING: 'binding_missing',
  CREDENTIAL_MISSING: 'credential_missing',
  CONSENT_MISSING: 'consent_missing',
  SIGNATURE_INVALID: 'signature_invalid',
  INTEGRITY_FAILED: 'integrity_failed',
  ALGORITHM_UNSUPPORTED: 'algorithm_unsupported',
  ALGORITHM_MISMATCH: 'algorithm_mismatch',
  ALGORITHM_NOT_ALLOWED: 'algorithm_not_allowed',
  RESIDENCY_VIOLATION: 'residency_violation',
  BUDGET_EXHAUSTED: 'budget_exhausted',
  RATE_LIMITED: 'rate_limited',
  TIMEOUT: 'timeout',
  UNAVAILABLE: 'unavailable',
  /** Something was sent that changes data, and no answer says whether it took effect. Not a failure, and not to be repeated blindly. */
  OUTCOME_UNKNOWN: 'outcome_unknown',
  INTERNAL: 'internal',
} as const);

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

/** Governed wording: says what the caller can do, and nothing about how the platform works inside. */
const PUBLIC_MESSAGES: Readonly<Record<ErrorCode, string>> = Object.freeze({
  tenant_missing: 'This request is not linked to an organisation, so it cannot be processed.',
  tenant_scope_violation: 'This request reached outside its organisation and was refused.',
  validation_failed: 'The request is not valid. Check the values and try again.',
  not_found: 'The requested item was not found.',
  conflict: 'The item changed or already exists. Reload and try again.',
  unauthenticated: 'Sign in is required for this request.',
  forbidden: 'You do not have permission for this request.',
  policy_denied: 'This request is not allowed by the rules in force.',
  confirmation_required: 'This action needs your confirmation before it can run.',
  confirmation_invalid: 'The confirmation is not valid or has expired. Start the action again.',
  binding_missing: 'This action is not connected to a system yet, so it cannot run.',
  credential_missing: 'This action cannot run because access to the connected system is not set up.',
  consent_missing: 'This request needs consent that has not been given.',
  signature_invalid: 'A signature could not be verified, so the request was refused.',
  integrity_failed: 'Protected data failed its integrity check, so the request was refused.',
  algorithm_unsupported: 'A required cryptographic algorithm is not available here.',
  algorithm_mismatch: 'A cryptographic value does not match the key it was used with.',
  algorithm_not_allowed: 'A cryptographic value uses an algorithm that is not accepted here.',
  residency_violation: 'This request would move data outside its permitted region and was refused.',
  budget_exhausted: 'The usage budget for this service is used up. Try again later.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  timeout: 'The request took too long. Try again.',
  unavailable: 'The service is temporarily unavailable. Try again shortly.',
  outcome_unknown: 'It is not known whether this was carried out. Check before you try again.',
  internal: 'Something went wrong on our side. The request was not completed.',
});

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['rate_limited', 'timeout', 'unavailable']);

/** What a client is shown. */
export interface PublicError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

export interface PlatformErrorOptions {
  /** The underlying failure. Internal only. */
  readonly cause?: unknown;
  /** Structured context for logs and audit records. Internal only. */
  readonly details?: Readonly<Record<string, unknown>>;
}

export function publicMessageFor(code: ErrorCode): string {
  return PUBLIC_MESSAGES[code];
}

export class PlatformError extends Error {
  readonly code: ErrorCode;
  readonly publicMessage: string;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  /**
   * @param detail internal description; defaults to the public message
   */
  constructor(code: ErrorCode, detail?: string, options: PlatformErrorOptions = {}) {
    if (!Object.hasOwn(PUBLIC_MESSAGES, code)) throw new TypeError(`unknown error code: ${String(code)}`);
    super(detail ?? PUBLIC_MESSAGES[code], 'cause' in options ? { cause: options.cause } : undefined);
    this.name = 'PlatformError';
    this.code = code;
    this.publicMessage = PUBLIC_MESSAGES[code];
    this.retryable = RETRYABLE.has(code);
    this.details = options.details;
  }

  toPublic(): PublicError {
    return { code: this.code, message: this.publicMessage, retryable: this.retryable };
  }

  /** Serialising an error by accident yields the public form only. */
  toJSON(): PublicError {
    return this.toPublic();
  }
}

export function isPlatformError(value: unknown): value is PlatformError {
  return value instanceof PlatformError;
}

/** Keeps a platform error; wraps anything else as `internal`, with the original as the cause. */
export function toPlatformError(value: unknown): PlatformError {
  if (value instanceof PlatformError) return value;
  const detail = value instanceof Error ? value.message : 'non-error value thrown';
  return new PlatformError(ErrorCodes.INTERNAL, detail, { cause: value });
}
