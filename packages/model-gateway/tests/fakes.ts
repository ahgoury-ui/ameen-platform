/**
 * What the gateway stands on in its own tests: fakes of the kernel's storage, ledger and identity
 * ports, a network that is a function, and time that moves only when told to. The real store and
 * ledger meet the gateway in packages/server/tests.
 */
import {
  ErrorCodes, PlatformError, SecretValue, createManualClock, cryptoRegistry, tenantIdOf, tenantScope, withTenant,
  type AuditEntry, type AuditLedgerPort, type ErrorCode, type IdentityPort, type JsonObject, type JsonValue, type ManualClock, type ModelRequest, type ModelResponse,
  type ModelStreamEvent, type Principal, type SecretRef, type StoragePort, type Tenant, type TenantId, type TenantScope,
} from '@ameen/kernel';
import assert from 'node:assert/strict';
import { createModelGateway, loadGatewayConfig, type FetchInit, type GatewayOptions, type ModelGateway } from '../src/index.js';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const SHOP = 'demo-shop';
export const HOTEL = 'demo-hotel';
/** No value of a real key: made up, and looked for in everything the gateway writes. */
export const KEY = 'sk-test-9f3KqZ-only-in-the-header';

const copy = <T>(value: T): T => structuredClone(value);
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** Lets everything that can go on without time or network do so. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await turn();
}

/** A clock and timers that move only by `advance`. Pauses between attempts are taken at once, and noted. */
export class ManualTime {
  readonly clock: ManualClock = createManualClock(START);
  readonly pauses: number[] = [];
  /** Pauses up to this long do not have to be waited for. */
  skipUpTo = 5000;
  readonly #waiting = new Set<{ at: number; fire: () => void }>();

  readonly wait = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      if (ms <= this.skipUpTo) {
        this.pauses.push(ms);
        return resolve();
      }
      const entry = { at: this.clock.now() + ms, fire: resolve };
      this.#waiting.add(entry);
      signal?.addEventListener('abort', () => {
        this.#waiting.delete(entry);
        resolve();
      });
    });

  /** Timers that were set and neither fired nor were cleared. */
  get pending(): number {
    return this.#waiting.size;
  }

  async advance(ms: number): Promise<void> {
    this.clock.advance(ms);
    for (const entry of [...this.#waiting]) {
      if (entry.at > this.clock.now()) continue;
      this.#waiting.delete(entry);
      entry.fire();
    }
    await settle();
  }
}

interface Row {
  value: JsonValue;
  version: number;
  expiresAt?: number;
}

const notUsed = async (): Promise<never> => {
  throw new Error('not used by the gateway');
};

export class FakeStorage {
  readonly #clock: ManualClock;
  readonly kvRows = new Map<string, Row>();
  readonly documentRows = new Map<string, Row>();
  readonly streams = new Map<string, { type: string; data: JsonObject; recordedAt: string; sequence: number }[]>();
  /** Every call whose name it returns true for rejects. */
  failing: ((call: string) => boolean) | undefined;

  constructor(clock: ManualClock) {
    this.#clock = clock;
  }

  async #enter(scope: TenantScope, call: string, ...parts: string[]): Promise<string> {
    const tenant = tenantIdOf(scope);
    await turn();
    if (this.failing?.(call)) throw new PlatformError(ErrorCodes.UNAVAILABLE, `fake storage: ${call} is down`);
    return [tenant, ...parts].join('|');
  }

  #live(key: string): Row | undefined {
    const row = this.kvRows.get(key);
    return row?.expiresAt !== undefined && row.expiresAt <= this.#clock.now() ? undefined : row;
  }

  /** What someone with the database would see. */
  dump(): string {
    return JSON.stringify([[...this.kvRows], [...this.documentRows], [...this.streams]]);
  }

  readonly port = {
    kv: {
      get: async (scope: TenantScope, namespace: string, key: string) => {
        const row = this.#live(await this.#enter(scope, `kv.get:${namespace}`, namespace, key));
        return row && { key, value: copy(row.value), version: row.version };
      },
      set: async (scope: TenantScope, namespace: string, key: string, value: JsonValue, options: { ifVersion?: number; ttlMs?: number } = {}) => {
        const id = await this.#enter(scope, `kv.set:${namespace}`, namespace, key);
        const version = this.#live(id)?.version ?? 0;
        if (options.ifVersion !== undefined && options.ifVersion !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'kv version');
        this.kvRows.set(id, { value: copy(value), version: version + 1, ...(options.ttlMs === undefined ? {} : { expiresAt: this.#clock.now() + options.ttlMs }) });
        return version + 1;
      },
      delete: notUsed, list: notUsed, increment: notUsed,
    },
    documents: {
      get: async (scope: TenantScope, collection: string, id: string) => {
        const row = this.documentRows.get(await this.#enter(scope, `documents.get:${collection}`, collection, id));
        return row && { id, value: copy(row.value), version: row.version, createdAt: '', updatedAt: '' };
      },
      put: async (scope: TenantScope, collection: string, id: string, value: JsonObject, options: { ifVersion?: number } = {}) => {
        const key = await this.#enter(scope, `documents.put:${collection}`, collection, id);
        const version = this.documentRows.get(key)?.version ?? 0;
        if (options.ifVersion !== undefined && options.ifVersion !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'document version');
        this.documentRows.set(key, { value: copy(value), version: version + 1 });
        return { id, value: copy(value), version: version + 1, createdAt: '', updatedAt: '' };
      },
      delete: notUsed, query: notUsed,
    },
    events: {
      append: async (scope: TenantScope, stream: string, events: readonly { type: string; data: JsonObject }[]) => {
        const key = await this.#enter(scope, `events.append:${stream}`, stream);
        const list = this.streams.get(key) ?? [];
        for (const event of events) list.push({ ...copy(event), recordedAt: new Date(this.#clock.now()).toISOString(), sequence: (list.at(-1)?.sequence ?? 0) + 1 });
        this.streams.set(key, list);
        return list.length;
      },
      read: async (scope: TenantScope, stream: string, { afterSequence = 0, limit = 100 } = {}) => {
        const list = this.streams.get(await this.#enter(scope, `events.read:${stream}`, stream)) ?? [];
        return copy(list.filter((event) => event.sequence > afterSequence).slice(0, limit));
      },
      trim: async (scope: TenantScope, stream: string, before: number) => {
        const key = await this.#enter(scope, `events.trim:${stream}`, stream);
        const list = this.streams.get(key) ?? [];
        this.streams.set(key, list.filter((event) => event.sequence >= before));
        return list.filter((event) => event.sequence < before).length;
      },
    },
  } as unknown as Pick<StoragePort, 'kv' | 'documents' | 'events'>;
}

export class FakeLedger {
  readonly entries: (AuditEntry & { readonly tenant: string })[] = [];
  failing = false;

  async #add(tenant: string, entry: AuditEntry): Promise<never> {
    await turn();
    if (this.failing) throw new Error('fake ledger: down');
    this.entries.push({ ...copy(entry), tenant });
    return { sequence: this.entries.length, hash: cryptoRegistry.hash('sha-256', '') } as never;
  }

  readonly port: Pick<AuditLedgerPort, 'append' | 'appendPlatform'> = {
    append: async (scope, entry) => this.#add(tenantIdOf(scope), entry),
    appendPlatform: async (_scope, entry) => this.#add('platform', entry),
  };

  refusals(tenant = SHOP): unknown[] {
    return this.entries.filter((entry) => entry.type === 'model.refused' && entry.tenant === tenant).map((entry) => entry.data['reason']);
  }
}

export interface Sent {
  readonly url: string;
  readonly init: FetchInit;
}
export type Answer = (sent: Sent, index: number) => Response | Promise<Response>;

/** The network: every request is kept as it went out. */
export class Net {
  readonly sent: Sent[] = [];
  answer: Answer;

  constructor(answer: Answer) {
    this.answer = answer;
  }

  readonly fetcher = async (url: string, init: FetchInit): Promise<Response> => {
    const sent = { url, init };
    this.sent.push(sent);
    return this.answer(sent, this.sent.length - 1);
  };

  bodies(): JsonObject[] {
    return this.sent.map(({ init }) => JSON.parse(init.body ?? '{}') as JsonObject);
  }

  /** Everything that left, as one text, without the headers named. */
  wire(...without: string[]): string {
    return JSON.stringify(this.sent.map(({ url, init }) => [url, Object.entries(init.headers).filter(([name]) => !without.includes(name)), init.body]));
  }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });

/** A chat-completions answer. */
export const chat = (content: string, usage: { prompt_tokens: number; completion_tokens: number } | undefined = { prompt_tokens: 10, completion_tokens: 5 }): JsonObject => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], ...(usage ? { usage } : {}),
});

/** A chat-completions stream of these texts. */
export const events = (texts: readonly string[], end = true): string =>
  texts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') +
  (end ? `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n` : '');

export const body = (text: string, size = text.length || 1): Response => {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
        controller.close();
      },
    }),
  );
};

/** A body whose parts a test sends one by one. */
export function pushed(): { readonly response: Response; push(text: string): void; close(): void; readonly state: { cancelled: boolean } } {
  const state = { cancelled: false };
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (control = controller), cancel: () => void (state.cancelled = true) });
  return { response: new Response(stream), push: (text) => control.enqueue(new TextEncoder().encode(text)), close: () => control.close(), state };
}

export function tenantOf(id: string, changes: Partial<Tenant> = {}): Tenant {
  const at = new Date(START).toISOString();
  return { id: id as TenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, ...changes };
}

export const ADMIN: Principal = { kind: 'staff', id: 'staff-admin', tenantId: SHOP as TenantId, authLevel: 'authenticated', roles: ['tenant_admin'], scopes: [], authenticatedAt: new Date(START).toISOString() };

/** Two providers of one kind, near and far, with a route each. Overrides replace whole parts. */
export function configOf(changes: Record<string, unknown> = {}): ReturnType<typeof loadGatewayConfig> {
  return loadGatewayConfig({
    providers: {
      near: { kind: 'openai-compatible', endpoint: 'https://near.example/v1', region: 'home-1', credentialRef: 'env:NEAR_KEY' },
      far: { kind: 'openai-compatible', endpoint: 'https://far.example/v1', region: 'abroad-1', credentialRef: 'env:FAR_KEY' },
    },
    routes: [
      { id: 'large', provider: 'near', model: 'large-model', tier: 'large', price: { input: '10', output: '30' } },
      { id: 'small', provider: 'far', model: 'small-model', tier: 'small', price: { input: '1', output: '3' } },
      { id: 'vectors', provider: 'near', use: 'embedding', model: 'vector-model', tier: 'large', price: { input: '1', output: '0' } },
    ],
    tasks: { compose: ['large', 'small'], classify: ['small'], embed: ['large'] },
    limits: { attempts: 1 },
    defaults: { allowedRoutes: '*', budgets: 'unlimited' },
    ...changes,
  });
}

export interface World {
  readonly gateway: ModelGateway;
  readonly storage: FakeStorage;
  readonly ledger: FakeLedger;
  readonly net: Net;
  readonly time: ManualTime;
  readonly forgotten: string[];
  /** Runs inside the flow of a tenant. */
  as<T>(fn: (scope: TenantScope) => Promise<T>, tenant?: Tenant): Promise<T>;
  ask(request?: Partial<ModelRequest>, tenant?: Tenant): Promise<ModelResponse>;
  read(request?: Partial<ModelRequest>, tenant?: Tenant): Promise<ModelStreamEvent[]>;
  usage(tenantId?: string): JsonObject[];
}

export const HELLO: ModelRequest = { task: 'compose', messages: [{ role: 'user', content: 'Hello' }] };

export function world(options: Partial<Omit<GatewayOptions, 'storage' | 'ledger'>> & { answer?: Answer; storage?: FakeStorage; ledger?: FakeLedger; time?: ManualTime } = {}): World {
  const { answer = () => json(chat('Hi there')), time = new ManualTime(), storage = new FakeStorage(time.clock), ledger = new FakeLedger(), ...rest } = options;
  const net = new Net(answer);
  const forgotten: string[] = [];
  let made = 0;
  const gateway = createModelGateway({
    config: configOf(),
    storage: storage.port,
    ledger: ledger.port,
    identity: { authorize: async () => undefined } as unknown as Pick<IdentityPort, 'authorize'>,
    secrets: { resolve: async () => new SecretValue(KEY), forget: (ref: SecretRef) => void forgotten.push(ref) },
    fetcher: net.fetcher,
    clock: time.clock,
    wait: time.wait,
    random: () => 1,
    ids: { next: (prefix = 'id') => `${prefix}_${(made += 1)}` },
    ...rest,
  });
  const as: World['as'] = (fn, tenant = tenantOf(SHOP)) => withTenant(tenant, () => fn(tenantScope(tenant.id)));
  return {
    gateway, storage, ledger, net, time, forgotten, as,
    ask: (request, tenant) => as((scope) => gateway.model.generate(scope, { ...HELLO, ...request }), tenant),
    read: (request, tenant) => as((scope) => collect(gateway.model.stream(scope, { ...HELLO, ...request })), tenant),
    usage: (tenantId = SHOP) => (storage.streams.get(`${tenantId}|model.usage`) ?? []).map((event) => event.data),
  };
}

export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) items.push(item);
  return items;
}

export const textIn = (list: readonly ModelStreamEvent[]): string => list.map((event) => (event.kind === 'text_delta' ? event.text : '')).join('');

/** Asserts a refusal by code and reason, and that no secret is in it. */
export async function refuses(task: Promise<unknown>, code: ErrorCode, reason?: string): Promise<PlatformError> {
  let found: unknown;
  await assert.rejects(task, (error) => {
    found = error;
    return true;
  });
  assert.ok(found instanceof PlatformError, `not a PlatformError: ${String(found)}`);
  assert.equal(found.code, code, `${found.message} ${JSON.stringify(found.details)}`);
  if (reason !== undefined) assert.equal(found.details?.['reason'], reason);
  assert.doesNotMatch(`${found.message}${found.stack}${JSON.stringify(found.details)}`, new RegExp(KEY));
  return found;
}
