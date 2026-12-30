/** What the parts of the identity package are given, and the few helpers they share. */
import {
  ErrorCodes,
  PlatformError,
  bindTenantContext,
  isPlatformError,
  platformScope,
  type ActorRef,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type JsonObject,
  type PlatformScope,
  type PlatformStoragePort,
  type StoragePort,
  type TenantScope,
  type WriteCondition,
} from '@ameen/kernel';

export interface IdentityDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  /** The tenant registry and the index from a host or an issuer to a tenant. */
  readonly platform: Pick<PlatformStoragePort, 'tenants' | 'directory'>;
  /** Where every refusal and every change is recorded. */
  readonly ledger: Pick<AuditLedgerPort, 'append' | 'appendPlatform'>;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

/**
 * Runs a platform-level call (the tenant directory, the tenant registry, the platform's own ledger)
 * in no tenant's flow, whoever calls. Made once, where the identity module is put together.
 */
export type Outside = <T>(fn: (scope: PlatformScope) => Promise<T>) => Promise<T>;

export function createOutside(): Outside {
  const run = bindTenantContext((fn: (scope: PlatformScope) => Promise<unknown>) => fn(platformScope()));
  return (fn) => run(fn) as ReturnType<typeof fn>;
}

export function conflict(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.CONFLICT, detail);
}

export const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

export const iso = (ms: number): string => new Date(ms).toISOString();

export function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

/**
 * A credential that is not accepted. Outside, every such refusal looks the same; `reason` says
 * which check refused, for the audit record and for tests, and never leaves the process.
 */
export function unauthenticated(reason: string, detail?: string, cause?: unknown): PlatformError {
  return new PlatformError(ErrorCodes.UNAUTHENTICATED, detail ?? `credential refused: ${reason}`, { details: { reason }, ...(cause === undefined ? {} : { cause }) });
}

/**
 * A check of a credential that broke in a way nobody foresaw. It refuses nobody's credential: nobody is signed in, the
 * caller may come again, and the record says that the check failed. What broke stays in `cause`, for the log only.
 */
export function checkFailed(cause: unknown): PlatformError {
  return new PlatformError(ErrorCodes.UNAVAILABLE, 'the credential could not be checked', { details: { reason: 'check_failed' }, cause });
}

/** What a failed check is answered with: a refusal of the platform as it is, anything else as a check that failed. */
export const refusalOf = (error: unknown): PlatformError => (isPlatformError(error) ? error : checkFailed(error));

export function forbidden(reason: string, detail?: string): PlatformError {
  return new PlatformError(ErrorCodes.FORBIDDEN, detail ?? `refused: ${reason}`, { details: { reason } });
}

export const reasonOf = (error: unknown): string => {
  const reason = isPlatformError(error) ? error.details?.['reason'] : undefined;
  return typeof reason === 'string' ? reason : isPlatformError(error) ? error.code : 'internal';
};

export const SYSTEM: ActorRef = Object.freeze({ kind: 'system', id: 'identity' });

/** Text of bounded length for an audit record: what a caller sent is never trusted to be short or printable. */
export function brief(value: unknown, max = 128): string {
  const text = typeof value === 'string' ? value : '';
  // eslint-disable-next-line no-control-regex
  return text.slice(0, max).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').toWellFormed();
}

export function checkedText(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !value.isWellFormed()) throw invalid(`${label} must be a text of 1 to ${max} characters`);
  return value;
}

export function record(deps: IdentityDeps, scope: TenantScope, type: string, actor: ActorRef, subject: string, data: JsonObject): Promise<unknown> {
  return deps.ledger.append(scope, { type, actor, subject, data, occurredAt: iso(deps.clock.now()) });
}

/**
 * A change with its record. The record is written first, so nothing takes effect that the ledger
 * does not know; if the change then fails, the ledger is told that as well, as `<type>_failed`.
 */
export async function recordedChange<T>(deps: IdentityDeps, scope: TenantScope, type: string, actor: ActorRef, subject: string, data: JsonObject, change: () => Promise<T>): Promise<T> {
  await record(deps, scope, type, actor, subject, data);
  try {
    return await change();
  } catch (error) {
    await record(deps, scope, `${type}_failed`, actor, subject, { ...data, failure: reasonOf(error) }).catch(() => undefined);
    throw error;
  }
}

/** A record as it is stored, with the version somebody names who replaces it. */
export type Stored<T> = T & { readonly version: number };
export const withVersion = <T>({ value, version }: { readonly value: unknown; readonly version: number }): Stored<T> => ({ ...(value as T), version });

/**
 * What to write over: what is stored now, or, when whoever replaces it says which version they saw
 * (0: none), that one and no other. Asked before the change is recorded; the store asks again.
 */
export async function writeOver(deps: IdentityDeps, scope: TenantScope, namespace: string, key: string, { ifVersion }: WriteCondition): Promise<WriteCondition> {
  if (ifVersion === undefined) return {};
  if (((await deps.storage.kv.get(scope, namespace, key))?.version ?? 0) !== ifVersion) throw new PlatformError(ErrorCodes.CONFLICT, 'this was changed since it was looked at');
  return { ifVersion };
}

/** For a refusal: the refusal stands whether or not its record could be written. */
export async function recordRefusal(deps: IdentityDeps, scope: TenantScope | PlatformScope, type: string, subject: string, data: JsonObject, actor: ActorRef = SYSTEM): Promise<void> {
  const entry = { type, actor, subject, data, occurredAt: iso(deps.clock.now()) };
  try {
    if ('tenantId' in scope) await deps.ledger.append(scope, entry);
    else await deps.ledger.appendPlatform(scope, entry);
  } catch {
    // Nothing was granted, so nothing is left unrecorded that took effect.
  }
}

/** A storage key for any text: its SHA-256 digest. Keys then have one length and hold no personal data. */
export function keyOf(crypto: CryptoRegistry, ...parts: readonly string[]): string {
  return crypto.hash('sha-256', parts.join('\u0000')).value;
}
