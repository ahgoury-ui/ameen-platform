/** What every part of the policy package is given, and the few helpers they share. */
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  isPlatformError,
  type ActorRef,
  type AuditLedgerPort,
  type AuditRecordRef,
  type Clock,
  type CryptoRegistry,
  type IdGenerator,
  type IdentityPort,
  type JsonObject,
  type Principal,
  type StoragePort,
  type TenantScope,
} from '@ameen/kernel';

export interface PolicyDeps {
  readonly storage: Pick<StoragePort, 'kv' | 'documents'>;
  /** Where every change and every refusal is recorded. A write that fails stops the operation. */
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  /** Decides who may propose, approve and use break-glass. */
  readonly identity: Pick<IdentityPort, 'authorize'>;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  readonly ids: IdGenerator;
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The actor a principal is in the record. The person behind it, as the identity module set it,
 * goes with it; what a caller says about whom it acts for is used only where no such person is known.
 */
export function actorOf(principal: Principal, onBehalfOf?: { readonly kind: ActorRef['kind']; readonly id: string }): ActorRef {
  const behind = principal.responsible ?? onBehalfOf;
  return behind === undefined ? { kind: principal.kind, id: principal.id } : { kind: principal.kind, id: principal.id, onBehalfOf: { kind: behind.kind, id: behind.id } };
}

/**
 * The people a principal counts as wherever two people are required: itself, and the person behind
 * it. A key someone issued, a key issued with that key, and an agent acting for someone are all
 * that someone.
 */
export function personsOf(principal: Principal): string[] {
  return principal.responsible === undefined ? [principal.id] : [principal.id, principal.responsible.id];
}

/** Whether a person stands behind the principal: a member of staff, or a credential a member of staff answers for. */
export const hasPerson = (principal: Principal): boolean => principal.kind === 'staff' || principal.responsible?.kind === 'staff';

export function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

export function conflict(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.CONFLICT, detail);
}

export function forbidden(detail: string, reason: string): PlatformError {
  return new PlatformError(ErrorCodes.FORBIDDEN, detail, { details: { reason } });
}

export const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

/** Keeps `unavailable`; turns every other failure of something policy depends on into it, with the cause. */
export function unavailable(detail: string, cause?: unknown): PlatformError {
  if (isPlatformError(cause) && cause.code === ErrorCodes.UNAVAILABLE) return cause;
  return new PlatformError(ErrorCodes.UNAVAILABLE, detail, cause === undefined ? {} : { cause });
}

/** `sha-256:<digest>` of the canonical JSON of a value: what binds an approval to exactly one content. */
export function digestOf(crypto: CryptoRegistry, value: unknown): string {
  return crypto.formatDigest(crypto.hash('sha-256', canonicalJson(value)));
}

export function checkedText(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.trim().length < min || value.length > max) throw invalid(`${label} must be a text of ${min} to ${max} characters`);
  return value;
}

export function record(deps: PolicyDeps, scope: TenantScope, type: string, actor: ActorRef, subject: string, data: JsonObject): Promise<AuditRecordRef> {
  return deps.ledger.append(scope, { type, actor, subject, data, occurredAt: iso(deps.clock.now()) });
}

/** Records something that is only for the record. Its failure never replaces the error being reported. */
export async function recordQuietly(deps: PolicyDeps, scope: TenantScope, type: string, actor: ActorRef, subject: string, data: JsonObject): Promise<void> {
  try {
    await record(deps, scope, type, actor, subject, data);
  } catch {
    // The caller is already refusing or failing; that outcome stands.
  }
}
