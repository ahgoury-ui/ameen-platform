/**
 * Fakes of the kernel ports the action gateway depends on: storage, the ledger, policy, the pack
 * registry, identity and secrets. The gateway may not import the packages that implement them
 * (decision 0001); the real ones meet it in packages/server/tests.
 */
import {
  ErrorCodes,
  PlatformError,
  SecretValue,
  canonicalJson,
  cryptoRegistry,
  tenantIdOf,
  type ActionBinding,
  type ActionDef,
  type AuditEntry,
  type AuditRecordRef,
  type DelegatedCredential,
  type DocumentStore,
  type JsonObject,
  type JsonValue,
  type KeyValueStore,
  type KvEntry,
  type PolicyDecision,
  type PolicyPort,
  type PolicyRequest,
  type Principal,
  type Receipt,
  type ReceiptBody,
  type SecretRef,
  type SecretsPort,
  type StoredDocument,
  type Tenant,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const SHOP = 'demo-shop';
export const HOTEL = 'demo-hotel';
export const iso = (ms: number): string => new Date(ms).toISOString();
const copy = <T>(value: T): T => structuredClone(value);
export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const down = (what: string): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, `fake: ${what} is down`);

export function tenant(id: string, mode: Tenant['mode'] = 'live', more: Partial<Tenant> = {}): Tenant {
  return { id: id as TenantId, displayName: id, mode, status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: iso(START), updatedAt: iso(START), ...more };
}

interface Row {
  value: JsonValue;
  version: number;
  expiresAt?: number;
}

export class FakeStorage {
  readonly #kv = new Map<string, Row>();
  readonly #documents = new Map<string, StoredDocument>();
  readonly #clock: { now(): number };
  readonly calls: string[] = [];
  /** When set, every call it returns true for rejects with `unavailable`. Given `area.method` and the namespace or collection. */
  failing: ((call: string, where: string) => boolean) | undefined;
  /** Called before a call takes effect: lets a test run something else at an exact point. */
  intercept: ((call: string, where: string) => Promise<void> | void) | undefined;

  constructor(clock: { now(): number }) {
    this.#clock = clock;
  }

  async #enter(scope: TenantScope, call: string, where: string): Promise<string> {
    const tenantId = tenantIdOf(scope);
    this.calls.push(`${call} ${where}`);
    await turn();
    await this.intercept?.(call, where);
    if (this.failing?.(call, where)) throw down(`storage ${call}`);
    return `${tenantId}\u0000${where}\u0000`;
  }

  #live(key: string): Row | undefined {
    const row = this.#kv.get(key);
    if (row?.expiresAt !== undefined && row.expiresAt <= this.#clock.now()) {
      this.#kv.delete(key);
      return undefined;
    }
    return row;
  }

  /** Everything that is stored, as someone with the database sees it. */
  dump(): string {
    return JSON.stringify([[...this.#kv.entries()], [...this.#documents.entries()]]);
  }

  /** The rows of one namespace of one tenant, as stored. */
  rows(tenantId: string, namespace: string): { key: string; row: Row }[] {
    const prefix = `${tenantId}\u0000${namespace}\u0000`;
    return [...this.#kv.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key: key.slice(prefix.length), row }));
  }

  /** Writes a row directly, as someone with the database could. */
  tamper(tenantId: string, namespace: string, key: string, change: (value: JsonValue) => JsonValue): void {
    const row = this.#kv.get(`${tenantId}\u0000${namespace}\u0000${key}`);
    if (!row) throw new Error('no such row');
    row.value = change(copy(row.value));
  }

  readonly kv: KeyValueStore = {
    get: async <T extends JsonValue>(scope: TenantScope, namespace: string, key: string) => {
      const row = this.#live(`${await this.#enter(scope, 'kv.get', namespace)}${key}`);
      return row && ({ key, value: copy(row.value), version: row.version } as KvEntry<T>);
    },
    set: async (scope, namespace, key, value, options = {}) => {
      const id = `${await this.#enter(scope, 'kv.set', namespace)}${key}`;
      const current = this.#live(id)?.version ?? 0;
      if (options.ifVersion !== undefined && options.ifVersion !== current) throw new PlatformError(ErrorCodes.CONFLICT, 'kv version');
      this.#kv.set(id, { value: copy(value), version: current + 1, ...(options.ttlMs === undefined ? {} : { expiresAt: this.#clock.now() + options.ttlMs }) });
      return current + 1;
    },
    delete: async (scope, namespace, key) => this.#kv.delete(`${await this.#enter(scope, 'kv.delete', namespace)}${key}`),
    list: async (scope, namespace) => {
      const prefix = await this.#enter(scope, 'kv.list', namespace);
      const keys = [...this.#kv.keys()].filter((id) => id.startsWith(prefix) && this.#live(id)).sort();
      return { items: keys.map((id) => ({ key: id.slice(prefix.length), value: copy(this.#kv.get(id)?.value as JsonValue), version: this.#kv.get(id)?.version ?? 0 })) };
    },
    increment: async () => {
      throw new Error('not used by the action gateway');
    },
  };

  readonly documents: DocumentStore = {
    get: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string) => {
      const found = this.#documents.get(`${await this.#enter(scope, 'documents.get', collection)}${id}`);
      return found && (copy(found) as StoredDocument<T>);
    },
    put: async <T extends JsonObject>(scope: TenantScope, collection: string, id: string, value: T, options: { ifVersion?: number } = {}) => {
      const key = `${await this.#enter(scope, 'documents.put', collection)}${id}`;
      const current = this.#documents.get(key);
      if (options.ifVersion !== undefined && options.ifVersion !== (current?.version ?? 0)) throw new PlatformError(ErrorCodes.CONFLICT, 'document version');
      const now = iso(this.#clock.now());
      const stored: StoredDocument<T> = { id, value: copy(value), version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now };
      this.#documents.set(key, stored);
      return copy(stored);
    },
    delete: async (scope, collection, id) => this.#documents.delete(`${await this.#enter(scope, 'documents.delete', collection)}${id}`),
    query: async <T extends JsonObject>(scope: TenantScope, collection: string) => {
      const prefix = await this.#enter(scope, 'documents.query', collection);
      return { items: [...this.#documents].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, doc]) => copy(doc) as StoredDocument<T>) };
    },
  };

  /** Changes a stored document directly. */
  tamperDocument(tenantId: string, collection: string, change: (value: JsonObject) => JsonObject): number {
    let changed = 0;
    for (const [key, doc] of this.#documents) {
      if (!key.startsWith(`${tenantId}\u0000${collection}\u0000`)) continue;
      this.#documents.set(key, { ...doc, value: change(copy(doc.value)) });
      changed += 1;
    }
    return changed;
  }
}

export type StoredReceipt = ReceiptBody & { readonly stage: string; readonly outcome: string };

export class FakeLedger {
  readonly receipts: StoredReceipt[] = [];
  readonly entries: (AuditEntry & { readonly tenantId: string })[] = [];
  /** Attempts to write a receipt, successful or not. */
  attempts = 0;
  failingReceipt: ((body: StoredReceipt, attempt: number) => boolean) | undefined;
  failingEntry: ((type: string) => boolean) | undefined;
  readonly #timeline: string[];

  constructor(timeline: string[]) {
    this.#timeline = timeline;
  }

  async writeReceipt(scope: TenantScope, body: ReceiptBody): Promise<Receipt> {
    const tenantId = tenantIdOf(scope);
    await turn();
    this.attempts += 1;
    const receipt = copy(body) as StoredReceipt;
    if (receipt.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'receipt of another tenant');
    if (typeof receipt.id !== 'string' || typeof receipt.stage !== 'string' || typeof receipt.outcome !== 'string') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'not a receipt');
    if (this.failingReceipt?.(receipt, this.attempts)) throw down('ledger');
    const earlier = this.receipts.find((item) => item.id === receipt.id && item.tenantId === tenantId);
    // As the ledger promises: an id is written once; the same content again changes nothing.
    if (earlier && canonicalJson(earlier) !== canonicalJson(receipt)) throw new PlatformError(ErrorCodes.CONFLICT, 'receipt id reused');
    if (!earlier) {
      this.receipts.push(receipt);
      this.#timeline.push(`receipt:${receipt.stage}/${receipt.outcome}`);
    }
    return { ...receipt, signature: { alg: 'ed25519', kid: 'fake', value: 'fake' } } as unknown as Receipt;
  }

  async append(scope: TenantScope, entry: AuditEntry): Promise<AuditRecordRef> {
    const tenantId = tenantIdOf(scope);
    await turn();
    if (this.failingEntry?.(entry.type)) throw down('ledger');
    this.entries.push({ ...copy(entry), tenantId });
    this.#timeline.push(`entry:${entry.type}`);
    return { sequence: this.entries.length, hash: cryptoRegistry.hash('sha-256', String(this.entries.length)) };
  }

  receipt(id: string): StoredReceipt {
    const found = this.receipts.find((item) => item.id === id);
    if (!found) throw new Error(`no receipt ${id}`);
    return found;
  }

  /** `stage/outcome` of every receipt, in order. */
  kinds(): string[] {
    return this.receipts.map((receipt) => `${receipt.stage}/${receipt.outcome}`);
  }
}

type Effect = PolicyDecision['effect'];
type Answer = Effect | 'unavailable' | (Partial<PolicyDecision> & { effect: Effect }) | JsonValue;

export class FakePolicy implements PolicyPort {
  readonly requests: (PolicyRequest & { readonly tenantId: string })[] = [];
  version = 'rules-1';
  /** What to answer. Default: allow. */
  answer: (request: PolicyRequest, call: number) => Answer = () => 'allow';
  readonly #clock: { now(): number };

  constructor(clock: { now(): number }) {
    this.#clock = clock;
  }

  async decide(scope: TenantScope, request: PolicyRequest): Promise<PolicyDecision> {
    this.requests.push({ ...request, tenantId: tenantIdOf(scope) });
    await turn();
    const answer = this.answer(request, this.requests.length);
    if (answer === 'unavailable') throw down('policy');
    const base = { policyVersion: this.version, reasons: [{ code: 'rule', ruleId: 'r-1' }], decidedAt: iso(this.#clock.now()) };
    if (typeof answer !== 'string') return (answer !== null && typeof answer === 'object' && 'effect' in answer ? { ...base, ...answer } : answer) as PolicyDecision;
    const more = answer === 'confirm' ? { confirmation: {} } : answer === 'step_up' ? { requiredAuthLevel: 'step_up' } : {};
    return { ...base, effect: answer, ...more } as unknown as PolicyDecision;
  }
}

export class FakePacks {
  readonly actions = new Map<string, ActionDef>();
  readonly defaults = new Map<string, ActionBinding>();
  failing = false;

  async action(_scope: TenantScope, id: string): Promise<ActionDef | undefined> {
    if (this.failing) throw down('packs');
    return this.actions.get(id);
  }

  async defaultBinding(_scope: TenantScope, id: string): Promise<ActionBinding | undefined> {
    return this.defaults.get(id);
  }
}

export class FakeIdentity {
  /** Permissions by principal id. */
  readonly permissions = new Map<string, readonly string[]>();
  readonly exchanges: { readonly principal: string; readonly audience: string }[] = [];
  exchange: (principal: Principal, audience: string) => DelegatedCredential | Promise<DelegatedCredential> = (_principal, audience) => ({ token: new SecretValue('delegated-token-1'), audience, expiresAt: iso(START + 300_000) });

  async authorize(_scope: TenantScope, principal: Principal, permission: string): Promise<void> {
    if (!this.permissions.get(principal.id)?.includes(permission)) throw new PlatformError(ErrorCodes.FORBIDDEN, 'no permission');
  }

  async exchangeCustomerToken(_scope: TenantScope, principal: Principal, audience: string): Promise<DelegatedCredential> {
    this.exchanges.push({ principal: principal.id, audience });
    return this.exchange(principal, audience);
  }
}

export class FakeSecrets implements SecretsPort {
  readonly values = new Map<string, string>();
  readonly asked: string[] = [];

  async resolve(_scope: unknown, ref: SecretRef): Promise<SecretValue> {
    this.asked.push(ref);
    const value = this.values.get(ref);
    if (value === undefined) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'no such secret');
    return new SecretValue(value);
  }
}
