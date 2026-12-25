/**
 * Fakes of the kernel ports identity depends on: tenant storage (key-value), platform storage (the
 * tenant registry and the directory) and the audit ledger. Identity may not import the packages
 * that implement them (decision 0001); the real ones meet it in packages/server/tests.
 */
import {
  ErrorCodes,
  PlatformError,
  SecretValue,
  assertPlatformScope,
  createManualClock,
  cryptoRegistry,
  tenantIdOf,
  tenantScope,
  type AuditEntry,
  type AuditRecordRef,
  type Clock,
  type CryptoRegistry,
  type ErrorCode,
  type JsonValue,
  type KeyValueStore,
  type KvEntry,
  type ManualClock,
  type PlatformScope,
  type Principal,
  type Tenant,
  type TenantDirectory,
  type TenantId,
  type TenantRegistry,
  type TenantScope,
} from '@ameen/kernel';
import assert from 'node:assert/strict';
import { createIdentity, type Identity, type IdentityOptions } from '../src/index.js';
import { TOKENS } from './fixtures/tokens.js';

const copy = <T>(value: T): T => structuredClone(value);
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const down = (what: string): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, `fake: ${what} is down`);

export class FakeStorage {
  readonly #rows = new Map<string, { value: JsonValue; version: number }>();
  /** Calls made, as `method tenant namespace`. */
  readonly calls: string[] = [];
  failing: ((call: string) => boolean) | undefined;
  /** Awaited before a call is carried out, and after it. For putting one caller's steps between another's, in a fixed order and without time. */
  before: ((call: string) => Promise<void>) | undefined;
  after: ((call: string) => Promise<void>) | undefined;

  async #enter(scope: TenantScope, method: string, namespace: string): Promise<string> {
    const tenantId = tenantIdOf(scope);
    const call = `${method} ${tenantId} ${namespace}`;
    this.calls.push(call);
    await turn();
    await this.before?.(call);
    if (this.failing?.(call)) throw down(call);
    return `${tenantId}\u0000${namespace}\u0000`;
  }

  /** What someone with the database has: every stored value, as text. */
  dump(): string {
    return JSON.stringify([...this.#rows.entries()]);
  }

  readonly kv: KeyValueStore = {
    get: async <T extends JsonValue>(scope: TenantScope, namespace: string, key: string) => {
      const row = this.#rows.get((await this.#enter(scope, 'get', namespace)) + key);
      const found = row && ({ key, value: copy(row.value), version: row.version } as KvEntry<T>);
      await this.after?.(`get ${tenantIdOf(scope)} ${namespace}`);
      return found;
    },
    set: async (scope, namespace, key, value, options = {}) => {
      const id = (await this.#enter(scope, 'set', namespace)) + key;
      const current = this.#rows.get(id)?.version ?? 0;
      if (options.ifVersion !== undefined && options.ifVersion !== current) throw new PlatformError(ErrorCodes.CONFLICT, 'kv version');
      this.#rows.set(id, { value: copy(value), version: current + 1 });
      await this.after?.(`set ${tenantIdOf(scope)} ${namespace}`);
      return current + 1;
    },
    delete: async (scope, namespace, key, options = {}) => {
      const id = (await this.#enter(scope, 'delete', namespace)) + key;
      if (options.ifVersion !== undefined && options.ifVersion !== (this.#rows.get(id)?.version ?? 0)) throw new PlatformError(ErrorCodes.CONFLICT, 'kv version');
      return this.#rows.delete(id);
    },
    list: async (scope, namespace, options = {}) => {
      const prefix = await this.#enter(scope, 'list', namespace);
      const items = [...this.#rows.entries()].filter(([id]) => id.startsWith(prefix)).map(([id, row]) => ({ key: id.slice(prefix.length), value: copy(row.value), version: row.version }));
      // Pages, as a store does: the cursor is where the next page starts.
      const [from, size] = [Number(options.cursor ?? 0), options.limit ?? 100];
      return { items: items.slice(from, from + size), ...(from + size < items.length ? { cursor: String(from + size) } : {}) };
    },
    increment: async () => {
      throw new Error('not used by identity');
    },
  };
}

export class FakePlatform {
  readonly #tenants = new Map<string, Tenant>();
  readonly #directory = new Map<string, TenantId>();
  readonly calls: string[] = [];
  /** Awaited after the directory has answered who holds a name, before the answer is returned. */
  afterResolve: (() => Promise<void>) | undefined;

  /** The keys entered in the directory under one kind. */
  directoryKeys(kind: string): string[] {
    return [...this.#directory.keys()].filter((id) => id.startsWith(`${kind}\u0000`)).map((id) => id.slice(kind.length + 1));
  }

  add(tenant: Tenant): void {
    this.#tenants.set(tenant.id, tenant);
  }

  readonly tenants: TenantRegistry = {
    get: async (scope: PlatformScope, tenantId: TenantId) => {
      assertPlatformScope(scope);
      this.calls.push(`tenants.get ${tenantId}`);
      await turn();
      const tenant = this.#tenants.get(tenantId);
      return tenant && { tenant: copy(tenant), version: 1 };
    },
    put: async () => {
      throw new Error('not used by identity');
    },
    erase: async () => {
      throw new Error('not used');
    },
    list: async () => {
      throw new Error('not used by identity');
    },
  };

  readonly directory: TenantDirectory = {
    resolve: async (scope, kind, key) => {
      assertPlatformScope(scope);
      this.calls.push(`directory.resolve ${kind}`);
      await turn();
      const owner = this.#directory.get(`${kind}\u0000${key}`);
      await this.afterResolve?.();
      return owner;
    },
    bind: async (scope, kind, key, tenantId) => {
      assertPlatformScope(scope);
      const owner = this.#directory.get(`${kind}\u0000${key}`) ?? tenantId;
      if (owner !== tenantId) throw new PlatformError(ErrorCodes.CONFLICT, 'bound to another tenant');
      this.#directory.set(`${kind}\u0000${key}`, tenantId);
    },
    unbind: async (scope, kind, key) => {
      assertPlatformScope(scope);
      return this.#directory.delete(`${kind}\u0000${key}`);
    },
  };
}

export interface LedgerEntry extends AuditEntry {
  /** `platform` for the platform's own ledger. */
  readonly tenantId: string;
}

export class FakeLedger {
  readonly entries: LedgerEntry[] = [];
  failing: ((type: string) => boolean) | undefined;

  async #add(tenantId: string, entry: AuditEntry): Promise<AuditRecordRef> {
    await turn();
    if (this.failing?.(entry.type)) throw down('ledger');
    assert.match(entry.type, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){0,7}$/, 'the ledger refuses this entry type');
    assert.ok(entry.subject === undefined || entry.subject.length <= 512);
    this.entries.push({ ...copy(entry), tenantId });
    return { sequence: this.entries.length, hash: cryptoRegistry.hash('sha-256', String(this.entries.length)) };
  }

  append = (scope: TenantScope, entry: AuditEntry) => this.#add(tenantIdOf(scope), entry);

  appendPlatform = (scope: PlatformScope, entry: AuditEntry) => {
    assertPlatformScope(scope);
    return this.#add('platform', entry);
  };

  types(tenantId: string = BANK): string[] {
    return this.entries.filter((entry) => entry.tenantId === tenantId).map((entry) => entry.type);
  }

  last(type: string): LedgerEntry {
    const found = this.entries.findLast((entry) => entry.type === type);
    assert.ok(found, `no ledger entry of type ${type}`);
    return found;
  }
}

export const START = TOKENS.issuedAtSeconds * 1000;
export const BANK = 'demo-bank';
export const HOTEL = 'demo-hotel';
export const SHOP = 'demo-shop';
export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY_MS = 86_400_000;
/** A signed-in member of a tenant's staff, as `authenticate` would give it. */
export function staffOf(tenantId: string, id: string, roles: readonly string[], more: Partial<Principal> = {}): Principal {
  return { kind: 'staff', id, tenantId: tenantId as TenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: new Date(START).toISOString(), ...more };
}
export const adminOf = (tenantId: string): Principal => staffOf(tenantId, 'staff-admin', ['tenant_admin']);
/** Staff of the platform's operator, signed in for one tenant: the one who binds host names and enters issuer names. */
export const operatorOf = (tenantId: string): Principal => staffOf(tenantId, 'platform:op-1', ['platform:owner']);
export const ADMIN: Principal = adminOf('demo-bank');
export const OPERATOR: Principal = operatorOf('demo-bank');

export function tenant(id: string, status: Tenant['status'] = 'active'): Tenant {
  const at = new Date(START).toISOString();
  return { id: id as TenantId, displayName: id, mode: 'demo', status, residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at };
}

export interface Fixture extends Identity {
  readonly storage: FakeStorage;
  readonly platform: FakePlatform;
  readonly ledger: FakeLedger;
  readonly clock: ManualClock;
  readonly bank: TenantScope;
  readonly hotel: TenantScope;
}

export function fixture(overrides: Partial<IdentityOptions> = {}): Fixture {
  const clock = createManualClock(START);
  const storage = new FakeStorage();
  const platform = new FakePlatform();
  const ledger = new FakeLedger();
  for (const id of [BANK, HOTEL]) platform.add(tenant(id));
  platform.add(tenant(SHOP, 'suspended'));
  const identity = createIdentity({ storage, platform, ledger, clock, crypto: cryptoRegistry, ...overrides });
  return { ...identity, storage, platform, ledger, clock, bank: tenantScope(BANK), hotel: tenantScope(HOTEL) };
}

export const secret = (text: string): SecretValue => new SecretValue(text);
export const b64 = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url');

/** An issuer whose tokens the tests can make: an Ed25519 key pair from the kernel registry. */
export interface TestIssuer {
  readonly jwk: Record<string, string>;
  /** A token with these claims over the defaults, signed with the issuer's key. */
  mint(claims?: Record<string, unknown>, header?: Record<string, unknown>): string;
  /** A token over exactly this header and payload text, signed. */
  sign(headerText: string, payloadText: string): string;
}

export const ISSUER = 'https://id.demo-bank.example';
export const AUDIENCE = 'ameen-demo';

export function testIssuer(kid = 'ed-1', crypto: CryptoRegistry = cryptoRegistry): TestIssuer {
  const pair = crypto.generateSigningKeyPair('ed25519', { kid });
  // An Ed25519 public key in SPKI form is 12 bytes of header and the 32 bytes of the key.
  const x = b64(Buffer.from(crypto.exportPublicKey(pair.publicKey).spki, 'base64url').subarray(12));
  const sign = (headerText: string, payloadText: string): string => {
    const input = `${b64(headerText)}.${b64(payloadText)}`;
    return `${input}.${crypto.sign(pair.privateKey, input).value}`;
  };
  return {
    jwk: { kty: 'OKP', crv: 'Ed25519', x, kid },
    sign,
    mint: (claims = {}, header = {}) => sign(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid, ...header }), JSON.stringify(defined({ iss: ISSUER, aud: AUDIENCE, sub: 'cust-7', iat: START / 1000, exp: START / 1000 + 600, ...claims }))),
  };
}

/** Without the members set to `undefined`: how a test leaves a claim out. */
export function defined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));
}

export function clockAt(ms = START): Clock {
  return createManualClock(ms);
}

export async function rejectsWith(run: Promise<unknown> | (() => Promise<unknown> | unknown), code: ErrorCode, reason?: string, label = ''): Promise<PlatformError> {
  let caught: unknown;
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof PlatformError, `${label} expected a PlatformError with ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, label);
  if (reason !== undefined) assert.equal(caught.details?.['reason'], reason, label);
  return caught;
}
