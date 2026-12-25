/**
 * A mock REST system behind the gateway's transport port, the actions, connector and bindings the
 * tests use, and a bench that wires a gateway over the fakes of ./ports.ts.
 */
import {
  createIdGenerator,
  createManualClock,
  tenantScope,
  withTenant,
  type ActionBinding,
  type ActionDef,
  type ActionOutcome,
  type ActionRequest,
  type ConfirmationSubmission,
  type ConnectorDef,
  type JsonObject,
  type JsonValue,
  type ManualClock,
  type Principal,
  type SecretRef,
  type Tenant,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import { createActionGateway, createOutbound, type ActionGateway, type ActionGatewayOptions, type AllowEntry, type ResolvedAddress, type Transport, type TransportReply, type TransportRequest } from '../src/index.js';
import { FakeIdentity, FakeLedger, FakePacks, FakePolicy, FakeSecrets, FakeStorage, HOTEL, SHOP, START, iso, tenant, turn } from './ports.js';

export { FakeIdentity, FakeLedger, FakePacks, FakePolicy, FakeSecrets, FakeStorage, HOTEL, SHOP, START, iso, tenant } from './ports.js';
export type { StoredReceipt } from './ports.js';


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
