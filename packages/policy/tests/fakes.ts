/**
 * Fakes of the kernel ports policy depends on: storage (key-value and documents, as the port
 * promises them), the audit ledger and the identity port. Policy may not import the packages that
 * implement them (decision 0001); the real ones meet it in packages/server/tests.
 */
import {
  ErrorCodes,
  PlatformError,
  createIdGenerator,
  createManualClock,
  cryptoRegistry,
  tenantIdOf,
  tenantScope,
  type ActionDef,
  type AuditEntry,
  type AuditRecordRef,
  type AuditLedgerPort,
  type Clock,
  type DocumentStore,
  type ErrorCode,
  type IdentityPort,
  type JsonObject,
  type JsonValue,
  type KeyValueStore,
  type KvEntry,
  type ManualClock,
  type PolicyRequest,
  type Principal,
  type StoredDocument,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import assert from 'node:assert/strict';
import { createPolicy, type Policy, type PolicyOptions, type RuleSet } from '../src/index.js';

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, detail);
const copy = <T>(value: T): T => structuredClone(value);
/** Lets other pending calls run first, as a database round trip would. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface KvRow {
  value: JsonValue;
  version: number;
  expiresAt?: number;
}

export class FakeStorage {
  readonly #kv = new Map<string, KvRow>();
  readonly #documents = new Map<string, StoredDocument>();
  readonly #clock: Clock;
  /** Calls made, by `area.method`. */
  readonly calls: string[] = [];
  /** When set, every call whose name it returns true for rejects with `unavailable`. */
  failing: ((call: string) => boolean) | undefined;
  /** Called before every call takes effect: lets a test run something else at an exact point. */
  intercept: ((call: string) => Promise<void> | void) | undefined;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async #enter(scope: TenantScope, call: string): Promise<string> {
    const tenantId = tenantIdOf(scope);
    this.calls.push(call);
    await turn();
    await this.intercept?.(call);
    if (this.failing?.(call)) throw new PlatformError(ErrorCodes.UNAVAILABLE, `fake storage: ${call} is down`);
    return tenantId;
  }

  /** Direct access for tests: what someone with the database has. */
  document(tenantId: string, collection: string, id: string): StoredDocument | undefined {
    return this.#documents.get(`${tenantId}\u0000${collection}\u0000${id}`);
  }

  #live(key: string): KvRow | undefined {
    const row = this.#kv.get(key);
    if (row?.expiresAt !== undefined && row.expiresAt <= this.#clock.now()) {
      this.#kv.delete(key);
      return undefined;
    }
    return row;
  }

  readonly kv: KeyValueStore = {
    get: async <T extends JsonValue>(scope: TenantScope, namespace: string, key: string) => {
      const row = this.#live(`${await this.#enter(scope, 'kv.get')}\u0000${namespace}\u0000${key}`);
      return row && ({ key, value: copy(row.value), version: row.version } as KvEntry<T>);
    },
    set: async (scope, namespace, key, value, options = {}) => {
      const id = `${await this.#enter(scope, 'kv.set')}\u0000${namespace}\u0000${key}`;
      const current = this.#live(id)?.version ?? 0;
      if (options.ifVersion !== undefined && options.ifVersion !== current) throw conflict('kv version');
      this.#kv.set(id, { value: copy(value), version: current + 1, ...(options.ttlMs === undefined ? {} : { expiresAt: this.#clock.now() + options.ttlMs }) });
      return current + 1;
    },
    delete: async (scope, namespace, key) => this.#kv.delete(`${await this.#enter(scope, 'kv.delete')}\u0000${namespace}\u0000${key}`),
    list: async (scope, namespace, { prefix = '', limit = 100, cursor = '' } = {}) => {
      const place = `${await this.#enter(scope, 'kv.list')}\u0000${namespace}\u0000`;
      const keys = [...this.#kv.keys()].filter((id) => id.startsWith(place + prefix) && this.#live(id)).map((id) => id.slice(place.length)).filter((key) => key > cursor).sort();
      const items = keys.slice(0, limit).map((key) => ({ key, ...(({ value, version }: KvRow) => ({ value: copy(value), version }))(this.#live(place + key) as KvRow) }));
      return { items, ...(keys.length > limit ? { cursor: keys[limit - 1] as string } : {}) };
    },
    increment: async () => {
      throw new Error('not used by policy');
    },
  };

  readonly documents: DocumentStore = {
    get: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string) => {
      const found = this.#documents.get(`${await this.#enter(scope, 'documents.get')}\u0000${collection}\u0000${id}`);
      return found && (copy(found) as StoredDocument<T>);
    },
    put: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string, value: T, options: { ifVersion?: number } = {}) => {
      const key = `${await this.#enter(scope, 'documents.put')}\u0000${collection}\u0000${id}`;
      const current = this.#documents.get(key);
      if (options.ifVersion !== undefined && options.ifVersion !== (current?.version ?? 0)) throw conflict('document version');
      const now = new Date(this.#clock.now()).toISOString();
      const stored: StoredDocument<T> = { id, value: copy(value), version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now };
      this.#documents.set(key, stored);
      return copy(stored);
    },
    delete: async (scope, collection, id) => this.#documents.delete(`${await this.#enter(scope, 'documents.delete')}\u0000${collection}\u0000${id}`),
    query: async <T extends JsonObject>(scope: TenantScope, collection: string, query: Parameters<DocumentStore['query']>[2] = {}) => {
      const prefix = `${await this.#enter(scope, 'documents.query')}\u0000${collection}\u0000`;
      const { where = {}, limit = 100 } = query;
      const items = [...this.#documents.entries()].filter(([key]) => key.startsWith(prefix)).map(([, doc]) => doc);
      return { items: items.filter((doc) => Object.entries(where).every(([field, value]) => doc.value[field] === value)).slice(0, limit).map((doc) => copy(doc) as StoredDocument<T>) };
    },
  };
}

export interface LedgerEntry extends AuditEntry {
  readonly tenantId: string;
  readonly sequence: number;
}

export class FakeLedger implements Pick<AuditLedgerPort, 'append'> {
  readonly entries: LedgerEntry[] = [];
  /** When set, appending an entry of a type it returns true for rejects. */
  failing: ((type: string) => boolean) | undefined;

  async append(scope: TenantScope, entry: AuditEntry): Promise<AuditRecordRef> {
    const tenantId = tenantIdOf(scope);
    await turn();
    if (this.failing?.(entry.type)) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'fake ledger: down');
    const sequence = this.entries.length + 1;
    this.entries.push({ ...copy(entry), tenantId, sequence });
    return { sequence, hash: cryptoRegistry.hash('sha-256', String(sequence)) };
  }

  types(tenantId = SHOP): string[] {
    return this.entries.filter((entry) => entry.tenantId === tenantId).map((entry) => entry.type);
  }

  last(type: string): LedgerEntry {
    const found = this.entries.findLast((entry) => entry.type === type);
    assert.ok(found, `no ledger entry of type ${type}`);
    return found;
  }
}

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const SHOP = 'demo-shop';
export const HOTEL = 'demo-hotel';
export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export function principal(id: string, kind: Principal['kind'] = 'staff', tenantId = SHOP): Principal {
  return { kind, id, tenantId: tenantId as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: new Date(START).toISOString() };
}

export interface Fixture extends Policy {
  readonly storage: FakeStorage;
  readonly ledger: FakeLedger;
  readonly clock: ManualClock;
  readonly shop: TenantScope;
  readonly hotel: TenantScope;
  /** Permissions by principal id; a principal that is not listed holds every permission. */
  readonly grants: Map<string, readonly string[]>;
  /** Every `authorize` call, as `id:permission`. */
  readonly asked: string[];
}

let nodes = 0;

export function fixture(overrides: Partial<PolicyOptions> & { storage?: FakeStorage; clock?: ManualClock; ledger?: FakeLedger } = {}): Fixture {
  const clock = overrides.clock ?? createManualClock(START);
  const storage = overrides.storage ?? new FakeStorage(clock);
  const ledger = overrides.ledger ?? new FakeLedger();
  const grants = new Map<string, readonly string[]>();
  const asked: string[] = [];
  const identity: Pick<IdentityPort, 'authorize'> = {
    async authorize(scope, who, permission) {
      asked.push(`${who.id}:${permission}`);
      const held = grants.get(who.id);
      if (who.tenantId !== tenantIdOf(scope) || (held && !held.includes(permission))) throw new PlatformError(ErrorCodes.FORBIDDEN);
    },
  };
  // Predictable, and different on every node: two fixtures on one storage never make the same id.
  const node = (nodes += 1);
  let n = 0;
  const ids = createIdGenerator({ clock, randomBytes: (length) => new Uint8Array(length).fill((n += 1)).fill(node, 0, 1) });
  const policy = createPolicy({ identity, ids, ...overrides, storage, ledger, clock });
  return { ...policy, storage, ledger, clock, shop: tenantScope(SHOP), hotel: tenantScope(HOTEL), grants, asked };
}

export const ALICE = principal('staff-alice');
export const BOB = principal('staff-bob');
export const CAROL = principal('staff-carol');

/** Stores a rule set and makes it the tenant's first active one. */
export async function activateFirst(f: Fixture, content: RuleSet, scope = f.shop): Promise<string> {
  const stored = await f.ruleSets.store(scope, content, ALICE);
  await f.ruleSets.bootstrap(scope, stored.version, ALICE);
  return `${stored.version}@${stored.digest}`;
}

/** Stores a rule set and activates it the regular way: Alice asks, Bob approves, Alice applies. */
export async function activateByApproval(f: Fixture, content: RuleSet, scope = f.shop): Promise<string> {
  const stored = await f.ruleSets.store(scope, content, ALICE);
  const change = await f.ruleSets.requestActivation(scope, { version: stored.version, reason: 'new rules', maker: ALICE });
  await f.approvals.decide(scope, change.id, { checker: BOB, approve: true });
  await f.approvals.apply(scope, change.id, { by: ALICE });
  return `${stored.version}@${stored.digest}`;
}

export function action(overrides: Partial<ActionDef> = {}): ActionDef {
  return {
    id: 'orders.refund',
    version: '1',
    title: { en: 'Refund an order' },
    description: 'Refunds an order',
    access: 'write',
    riskTier: 'medium',
    minStrategyLevel: 'L3',
    maxAutonomy: 'L3',
    slots: [{ name: 'total', type: 'amount', required: true, description: 'How much' }],
    confirmation: 'policy',
    resultMasking: [],
    dataClassification: 'personal',
    idempotent: false,
    ...overrides,
  };
}

export function request(overrides: Partial<PolicyRequest> = {}, at = START): PolicyRequest {
  return {
    action: action(),
    args: { total: '120.00', currency: 'AED', orderId: 'o-1' },
    actor: { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } },
    customer: { id: 'cust-7', authLevel: 'authenticated' },
    channel: { kind: 'web' },
    sessionId: 'sess-1',
    strategyLevel: 'L3',
    at: new Date(at).toISOString(),
    ...overrides,
  };
}

export async function rejectsWith(run: Promise<unknown> | (() => Promise<unknown>), code: ErrorCode, label = ''): Promise<PlatformError> {
  let caught: unknown;
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof PlatformError, `${label} expected a PlatformError with ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, label);
  return caught;
}

export const reasonOf = (error: PlatformError): unknown => error.details?.['reason'];
