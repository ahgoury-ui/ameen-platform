/**
 * Fakes of the kernel ports the action gateway depends on, and a mock REST system behind the
 * gateway's transport port. The gateway may not import the packages that implement those ports
 * (decision 0001); the real ones meet it in packages/server/tests.
 */
import {
  ErrorCodes,
  PlatformError,
  SecretValue,
  canonicalJson,
  createIdGenerator,
  createManualClock,
  cryptoRegistry,
  tenantIdOf,
  tenantScope,
  withTenant,
  type ActionBinding,
  type ActionDef,
  type ActionOutcome,
  type ActionRequest,
  type AuditEntry,
  type AuditRecordRef,
  type ConfirmationSubmission,
  type ConnectorDef,
  type DelegatedCredential,
  type DocumentStore,
  type JsonObject,
  type JsonValue,
  type KeyValueStore,
  type KvEntry,
  type ManualClock,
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
import { createActionGateway, createOutbound, type ActionGateway, type ActionGatewayOptions, type AllowEntry, type ResolvedAddress, type Transport, type TransportReply, type TransportRequest } from '../src/index.js';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const SHOP = 'demo-shop';
export const HOTEL = 'demo-hotel';
export const iso = (ms: number): string => new Date(ms).toISOString();
const copy = <T>(value: T): T => structuredClone(value);
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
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
    list: async () => {
      throw new Error('not used by the action gateway');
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
    query: async () => {
      throw new Error('not used by the action gateway');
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
    const more = answer === 'confirm' ? { confirmation: {} } : answer === 'step_up' ? { requiredAuthLevel: 'strong' } : {};
    return { ...base, effect: answer, ...more } as PolicyDecision;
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

export interface SystemCall {
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: JsonValue | undefined;
}

const json = (status: number, body: JsonValue, headers: Record<string, string> = {}): TransportReply => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: new TextEncoder().encode(JSON.stringify(body)) });

/** What the mock system knows about the customer of order `o-1`. None of the three may ever be seen outside the gateway. */
export const CARD = '4111111111111111';
export const EMAIL = 'pat.lee@customers.example';
export const NATIONAL_ID = '784-1987-1234567-1';

/**
 * A small order system that speaks REST. It does a refund once per idempotency key, as a careful
 * system does, and counts every request it receives.
 */
export class OrderSystem {
  readonly calls: SystemCall[] = [];
  readonly refunds: { readonly orderId: string; readonly key: string | undefined; readonly total: JsonValue }[] = [];
  /** Answers instead of the system when it returns something. */
  instead: ((call: SystemCall, count: number, request: TransportRequest) => TransportReply | Promise<TransportReply> | undefined) | undefined;
  readonly #timeline: string[];

  constructor(timeline: string[]) {
    this.#timeline = timeline;
  }

  readonly transport: Transport = async (request) => {
    const url = new URL(request.url);
    const call: SystemCall = { method: request.method, path: `${url.pathname}${url.search}`, host: url.host, address: request.address, headers: { ...request.headers }, body: request.body === undefined ? undefined : (JSON.parse(request.body) as JsonValue) };
    this.calls.push(call);
    this.#timeline.push(`system:${call.method} ${url.pathname}`);
    await turn();
    const other = await this.instead?.(call, this.calls.length, request);
    if (other) return other;
    const order = /^\/api\/orders\/([^/]+)$/.exec(url.pathname);
    if (order && request.method === 'GET') {
      if (order[1] !== 'o-1') return json(404, { error: `no order ${order[1]} for card ${CARD}` });
      return json(200, { id: 'o-1', status: 'paid', total: '120.00', customer: { id: 'cust-7', email: EMAIL, card: CARD, nationalId: NATIONAL_ID }, lines: [{ sku: 'sku-1', note: `gift for ${EMAIL}` }] });
    }
    const refund = /^\/api\/orders\/([^/]+)\/refunds$/.exec(url.pathname);
    if (refund && request.method === 'POST') {
      const key = request.headers['idempotency-key'];
      const total = (call.body as JsonObject | undefined)?.['total'] ?? null;
      if (!this.refunds.some((item) => item.key === key && key !== undefined)) this.refunds.push({ orderId: refund[1] as string, key, total });
      return json(201, { refundId: `rf-${this.refunds.length}`, orderId: refund[1] as string, total, card: CARD });
    }
    return json(404, { error: 'no such route' });
  };

  gets(): number {
    return this.calls.filter((call) => call.method === 'GET').length;
  }

  posts(): number {
    return this.calls.filter((call) => call.method === 'POST').length;
  }
}

export const reply = json;

/** A read of an order. The slot `customerId` names whose data it is, so the gateway sets it. */
export const LOOKUP: ActionDef = {
  id: 'orders.lookup', version: '1', title: { en: 'Look up an order' }, description: 'Reads one order', access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3',
  slots: [{ name: 'orderId', type: 'string', required: true, description: 'The order', pattern: '^o-[0-9]{1,6}$' }, { name: 'customerId', type: 'string', required: true, description: 'Whose order', bind: 'customer.id' }],
  confirmation: 'never', dataClassification: 'personal', idempotent: true,
  resultMasking: [{ path: '/customer/card', strategy: 'partial', keepLast: 4 }, { path: '/customer/email', strategy: 'redact' }, { path: '/customer/nationalId', strategy: 'drop' }, { path: '/lines/*/note', strategy: 'hash' }],
};

/** A write of high risk: the gateway asks for confirmation whatever policy says. */
export const REFUND: ActionDef = {
  id: 'orders.refund', version: '1', title: { en: 'Refund an order' }, description: 'Refunds an order', access: 'write', riskTier: 'high', minStrategyLevel: 'L3', maxAutonomy: 'L3',
  slots: [{ name: 'orderId', type: 'string', required: true, description: 'The order' }, { name: 'total', type: 'amount', required: true, description: 'How much', maximum: 500 }, { name: 'customerId', type: 'string', required: true, description: 'Whose order', bind: 'customer.id' }],
  confirmation: 'policy', dataClassification: 'personal', idempotent: false, resultMasking: [{ path: '/card', strategy: 'drop' }],
};

export const CONNECTOR: ConnectorDef = {
  id: 'orders', kind: 'rest', displayName: 'Order system', region: 'local' as ConnectorDef['region'], location: 'https://orders.demo-shop.example/api', credentialRef: 'env:ORDERS_TOKEN' as SecretRef, readOnly: false, enabled: true,
  settings: { operations: { getOrder: { method: 'GET', path: '/orders/{orderId}' }, refundOrder: { method: 'POST', path: '/orders/{orderId}/refunds' } } },
};

export const LOOKUP_BINDING: ActionBinding = {
  actionId: 'orders.lookup', version: '1', source: 'tenant', target: { kind: 'connector', ref: 'orders', operation: 'getOrder' },
  argumentMapping: [{ to: '/path/orderId', from: '/orderId' }, { to: '/query/customer', from: '/customerId' }], resultMapping: [], approval: { state: 'pending' }, secrets: {},
};

export const REFUND_BINDING: ActionBinding = {
  actionId: 'orders.refund', version: '1', source: 'tenant', target: { kind: 'connector', ref: 'orders', operation: 'refundOrder' },
  argumentMapping: [{ to: '/path/orderId', from: '/orderId' }, { to: '/body/total', from: '/total' }, { to: '/body/reason', template: 'refund of {{/orderId}} for {{/customerId}}' }],
  resultMapping: [{ to: '/refundId', from: '/refundId' }, { to: '/card', from: '/card' }, { to: '/refunded', from: '/total' }], approval: { state: 'pending' }, secrets: {},
};

export const ADMIN: Principal = { kind: 'staff', id: 'staff-admin', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: ['tenant_admin'], scopes: [], authenticatedAt: iso(START) };
export const CUSTOMER = { id: 'cust-7', authLevel: 'authenticated' } as const;
export const AGENT = { kind: 'agent', id: 'orders-agent', onBehalfOf: { kind: 'customer', id: 'cust-7' } } as const;

export interface BenchOptions {
  readonly allow?: readonly AllowEntry[];
  readonly transport?: Transport;
  readonly gateway?: Partial<ActionGatewayOptions>;
  readonly hosts?: Readonly<Record<string, readonly ResolvedAddress[]>>;
}

export interface Bench {
  readonly clock: ManualClock;
  readonly storage: FakeStorage;
  readonly ledger: FakeLedger;
  readonly policy: FakePolicy;
  readonly packs: FakePacks;
  readonly identity: FakeIdentity;
  readonly secrets: FakeSecrets;
  readonly system: OrderSystem;
  readonly gateway: ActionGateway;
  /** What happened, in order: receipts, ledger entries, requests the system received. */
  readonly timeline: string[];
  /** The names that were resolved. */
  readonly resolved: string[];
  /** Waits the gateway asked for, in milliseconds. None takes real time. */
  readonly waits: number[];
  readonly tenants: Map<string, Tenant>;
  /** Runs inside the tenant's flow, as the runtime does. */
  as<T>(tenantId: string, fn: (scope: TenantScope) => Promise<T>): Promise<T>;
  request(more?: Partial<ActionRequest>, tenantId?: string): Promise<ActionOutcome>;
  confirm(token: string, more?: Partial<ConfirmationSubmission>, tenantId?: string): Promise<ActionOutcome>;
  /** Puts a connector or a binding into force, as an approved change does. */
  installConnector(connector?: ConnectorDef, tenantId?: string): Promise<void>;
  installBinding(binding: ActionBinding, tenantId?: string): Promise<void>;
}

let keys = 0;

export function bench(options: BenchOptions = {}): Bench {
  const clock = createManualClock(START);
  const timeline: string[] = [];
  const resolved: string[] = [];
  const waits: number[] = [];
  const storage = new FakeStorage(clock);
  const ledger = new FakeLedger(timeline);
  const policy = new FakePolicy(clock);
  const packs = new FakePacks();
  const identity = new FakeIdentity();
  const secrets = new FakeSecrets();
  const system = new OrderSystem(timeline);
  const hosts: Record<string, readonly ResolvedAddress[]> = { 'orders.demo-shop.example': [{ address: '93.184.216.34', family: 4 }], ...options.hosts };
  // A wait never ends by itself here: nothing times out unless a test says so.
  const never = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      waits.push(ms);
      if (signal?.aborted) return resolve();
      signal?.addEventListener('abort', () => resolve(), { once: true });
      if (!signal) resolve();
    });
  const outbound = createOutbound({
    transport: options.transport ?? system.transport,
    resolver: async (hostname) => {
      resolved.push(hostname);
      const found = hosts[hostname];
      if (!found) throw new Error('no such host');
      return found;
    },
    wait: never,
    ...(options.allow ? { allow: options.allow } : {}),
  });
  let n = 0;
  const ids = createIdGenerator({ clock, randomBytes: (length) => new Uint8Array(length).fill((n += 1) % 251) });
  for (const action of [LOOKUP, REFUND]) packs.actions.set(action.id, action);
  identity.permissions.set(ADMIN.id, ['config.propose', 'config.approve']);
  secrets.values.set('env:ORDERS_TOKEN', 'orders-system-credential-1');
  const gateway = createActionGateway({ storage, ledger, policy, packs, identity, secrets, clock, ids, wait: never, connectors: { outbound }, ...options.gateway });
  const tenants = new Map([[SHOP, tenant(SHOP)], [HOTEL, tenant(HOTEL)]]);
  const as = <T>(tenantId: string, fn: (scope: TenantScope) => Promise<T>): Promise<T> => withTenant(tenants.get(tenantId) ?? tenant(tenantId), () => fn(tenantScope(tenantId)));
  let changes = 0;
  const activate = async (kind: number, proposal: { payload: JsonObject }, tenantId: string): Promise<void> => {
    const changeKind = gateway.changeKinds[kind];
    if (!changeKind) throw new Error('no such change kind');
    await changeKind.apply(tenantScope(tenantId), { id: `chg-${(changes += 1)}`, subject: changeKind.subjectOf(proposal.payload), payload: proposal.payload, appliedBy: { kind: 'staff', id: 'staff-checker' } });
  };
  return {
    clock, storage, ledger, policy, packs, identity, secrets, system, gateway, timeline, resolved, waits, tenants, as,
    request: (more = {}, tenantId = SHOP) =>
      as(tenantId, (scope) => gateway.request(scope, { actionId: 'orders.lookup', args: { orderId: 'o-1' }, actor: AGENT, customer: CUSTOMER, channel: { kind: 'web' }, sessionId: 'sess-1', turnId: 'turn-1', strategyLevel: 'L3', idempotencyKey: `key-${(keys += 1)}`, ...more })),
    confirm: (token, more = {}, tenantId = SHOP) => as(tenantId, (scope) => gateway.confirm(scope, { token, accepted: true, actor: { kind: 'customer', id: 'cust-7' }, customer: CUSTOMER, sessionId: 'sess-1', turnId: 'turn-2', ...more })),
    installConnector: async (connector = CONNECTOR, tenantId = SHOP) => activate(1, await gateway.connectors.propose(tenantScope(tenantId), connector, { ...ADMIN, tenantId: tenantId as TenantId }), tenantId),
    installBinding: async (binding, tenantId = SHOP) => activate(0, await gateway.bindings.propose(tenantScope(tenantId), binding, { ...ADMIN, tenantId: tenantId as TenantId }), tenantId),
  };
}

/** A bench with the order system connected and both actions bound for the shop. */
export async function connected(options: BenchOptions = {}): Promise<Bench> {
  const made = bench(options);
  await made.installConnector();
  await made.installBinding(LOOKUP_BINDING);
  await made.installBinding(REFUND_BINDING);
  return made;
}

/** The token of an outcome that asks for confirmation. */
export function tokenOf(outcome: ActionOutcome): string {
  if (outcome.status !== 'confirmation_required') throw new Error(`expected a confirmation request, got ${outcome.status}`);
  return outcome.confirmation.token;
}

/** Everything that left the gateway or was kept by it, as one text: outcomes, receipts, ledger entries, stored rows. */
export function everythingKept(made: Bench, outcomes: readonly unknown[]): string {
  return JSON.stringify([outcomes, made.ledger.receipts, made.ledger.entries, made.storage.dump()]);
}
