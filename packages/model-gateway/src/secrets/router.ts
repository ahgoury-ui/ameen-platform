/**
 * The kernel's `SecretsPort` over the configured secret stores. It decides who may use a reference,
 * and keeps the values of remote stores for a short while, so that a rotated secret is noticed.
 */
import { ErrorCodes, PlatformScope, assertPlatformScope, isPlatformError, parseSecretRef, systemClock, tenantIdOf, type Clock, type SecretRef, type SecretValue, type SecretsPort, type TenantScope } from '@ameen/kernel';
import { fail } from '../common.js';
import { missing, type LocalSecrets, type SecretAdapter } from './types.js';

export interface SecretsOptions {
  readonly adapters: readonly SecretAdapter[];
  /**
   * What a tenant may name, per scheme: how a locator must begin, with `{tenant}` for the tenant's
   * id, such as `{ vault: 'kv/tenants/{tenant}/' }`. A scheme that is not listed is not for tenants.
   */
  readonly tenantPrefixes?: Readonly<Record<string, string>>;
  /** How long a value of a remote store may be kept. 0 keeps none. */
  readonly keepMs?: number;
  readonly clock?: Clock;
}

export interface Secrets extends SecretsPort {
  /** Drops what is kept for a reference, as after a rotation or when the value was refused. */
  forget(ref: SecretRef): void;
  /** Whether a reference lies where this tenant's may lie. Nothing is looked up, so it does not tell whether there is a secret. */
  mayUse(scope: TenantScope, ref: string): boolean;
}

const KEEP_MS = 300_000;
const LONGEST_KEEP_MS = 3_600_000;
/** `{tenant}` must be followed by a sign that no tenant id has: otherwise `demo` could read what is kept for `demo-shop`. */
const PREFIX = /^[^{}%\\]*\{tenant\}[/_.:][^{}%\\]*$/;
/** Forms that a store may read as another path. */
const DETOUR = /\.\.|%|\/\/|\\/;

interface Kept {
  readonly value: Promise<SecretValue>;
  readonly until: number;
}

function passes(check: () => void): boolean {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}

export function createSecrets(options: SecretsOptions): Secrets {
  const { tenantPrefixes = {}, keepMs = KEEP_MS, clock = systemClock } = options;
  const adapters = new Map(options.adapters.map((adapter) => [adapter.scheme, adapter]));
  const kept = new Map<string, Kept>();
  if (adapters.size !== options.adapters.length) throw fail(ErrorCodes.VALIDATION_FAILED, 'secret_scheme_twice');
  if (!(keepMs >= 0 && keepMs <= LONGEST_KEEP_MS)) throw fail(ErrorCodes.VALIDATION_FAILED, 'secret_keep_time_invalid');
  if (!Object.values(tenantPrefixes).every((prefix) => PREFIX.test(prefix))) throw fail(ErrorCodes.VALIDATION_FAILED, 'secret_prefix_invalid');

  function parse(ref: SecretRef): { readonly adapter: SecretAdapter; readonly scheme: string; readonly locator: string } {
    const { scheme, locator } = parseSecretRef(ref, [...adapters.keys()]);
    return { adapter: adapters.get(scheme) as SecretAdapter, scheme, locator };
  }

  const local: LocalSecrets = async (ref) => {
    const { adapter, locator } = parse(ref);
    if (!adapter.local) throw missing('secret_reference_refused');
    return adapter.read(locator, local);
  };

  function checkTenant(scope: TenantScope, scheme: string, locator: string): void {
    const tenant = tenantIdOf(scope);
    const prefix = Object.hasOwn(tenantPrefixes, scheme) ? tenantPrefixes[scheme]?.replace('{tenant}', tenant) : undefined;
    if (prefix === undefined || !locator.startsWith(prefix) || DETOUR.test(locator)) throw missing('secret_not_for_tenant');
  }

  async function read(adapter: SecretAdapter, locator: string): Promise<SecretValue> {
    try {
      return await adapter.read(locator, local);
    } catch (error) {
      throw isPlatformError(error) && error.code === ErrorCodes.CREDENTIAL_MISSING ? error : missing('secret_store_failed');
    }
  }

  return {
    async resolve(scope, ref) {
      const { adapter, scheme, locator } = parse(ref);
      if (PlatformScope.is(scope)) assertPlatformScope(scope);
      else checkTenant(scope as TenantScope, scheme, locator);
      const now = clock.now();
      for (const [key, entry] of kept) if (entry.until <= now) kept.delete(key);
      if (adapter.local || keepMs === 0) return read(adapter, locator);
      const existing = kept.get(ref);
      if (existing) return existing.value;
      const entry: Kept = { value: read(adapter, locator), until: now + keepMs };
      kept.set(ref, entry);
      entry.value.catch(() => {
        if (kept.get(ref) === entry) kept.delete(ref);
      });
      return entry.value;
    },
    forget: (ref) => void kept.delete(ref),
    mayUse: (scope, ref) => passes(() => ((parsed) => checkTenant(scope, parsed.scheme, parsed.locator))(parse(ref as SecretRef))),
  };
}
