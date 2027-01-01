/** Servers of a deployment as the count and the invoices of a tenant meet them: the real store and ledger, a clock in the hand, and a store that goes away at any write. */
import assert from 'node:assert/strict';
import { cryptoRegistry, platformScope, tenantScope, withTenant, type BillingInvoice, type BillingPort, type BillingState, type JsonObject, type PublicKeyRecord, type StoragePort, type Tenant, type TenantId } from '@ameen/kernel';
import { MemoryStore, type StoreAdapter } from '@ameen/store';
import { LEDGER_STREAM, Recounter, createLocalSigner, createTrust, type LedgerRecord, type PlatformEventLog, type Recount } from '@ameen/trust';
import { createMetering, type Metering } from '../src/metering/index.js';
import { INVOICES, type Invoice } from '../src/metering/invoices.js';
import { METERING } from '../src/metering/meter.js';
import { createTenantUsage, type TenantUsage, type UsageDeps } from '../src/metering/usage.js';
import { readPlan } from '../src/metering/plans.js';

export const SHOP = tenantScope('demo-shop');
export const HOTEL = tenantScope('demo-hotel');
const HOME = tenantScope('ameen-platform');
export const JANUARY = Date.parse('2027-01-20T10:00:00.000Z');
export const FEBRUARY = Date.parse('2027-02-01T02:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const PLAN: JsonObject = {
  id: 'harbour', title: { en: 'Harbour', ar: 'المرفأ' }, edition: 'cloud', currency: 'XTS', fee: '10', features: [],
  measures: { turns: { included: 2, above: { price: '0.1' } }, conversations: { included: 100, above: 'stop' } },
};
export const checkedPlan = (more: JsonObject = {}): JsonObject => ({ ...(readPlan({ ...PLAN, ...more }) as unknown as JsonObject), version: 1 });

/** How the store fails: before it writes, or after, so that whoever wrote does not know. From then on it stays away until it is told to come back. */
export interface Failing {
  left: number;
  how: 'before' | 'after';
  reached: boolean;
}

/** A company that sends invoices, in one variable: what came, how often, and what it says. */
export function standIn(): BillingPort & { readonly got: Map<string, BillingInvoice>; calls: number; looked: number; before: () => void; after: () => void; says: BillingState } {
  const got = new Map<string, BillingInvoice>();
  return {
    name: 'stand-in', sends: true, got, calls: 0, looked: 0, before: () => undefined, after: () => undefined, says: 'accepted',
    async send(_scope, invoice) {
      this.calls += 1;
      this.before();
      if (!got.has(invoice.id)) got.set(invoice.id, invoice);
      this.after();
      return this.says;
    },
    async lookUp(_scope, id) {
      this.looked += 1;
      return got.has(id) ? this.says : 'not_known';
    },
  };
}

export interface Office {
  readonly store: StoreAdapter;
  readonly time: { now: number };
  readonly failing: Failing;
  /** The entries of the platform's own ledger. */
  /** Something is written to the platform's ledger, by a person or by a server itself. */
  acted(kind: 'staff' | 'system'): Promise<void>;
  onPlatform(type?: string): Promise<readonly JsonObject[]>;
  readonly trouble: string[];
  readonly billing: ReturnType<typeof standIn>;
  readonly keys: readonly PublicKeyRecord[];
  readonly tenants: Record<string, Tenant>;
  /** No server made a round since the last one, or the clock jumped. Without this the time a test sets has passed as it does where servers run. */
  jumped: boolean;
  /** The rounds of other servers while the time went by: in each `tend`, if not `jumped`. */
  passed(): Promise<void>;
  /** For how many months the operator keeps invoices. */
  keepsMonths: number | undefined;
  /** One more server on the same store. */
  server(billing?: BillingPort): { readonly metering: Metering; readonly usage: TenantUsage; readonly inside: <T>(work: (metering: Metering) => Promise<T>, tenant?: string) => Promise<T> };
  entry(type: string, data: JsonObject, tenant?: string): Promise<void>;
  turn(id: string, more?: JsonObject, tenant?: string): Promise<void>;
  called(cost: string, tenant?: string): void;
  /** Happens once, when a server next adds up what models were asked. */
  meanwhile: (() => Promise<unknown>) | undefined;
  plan(plan: JsonObject | null, from: string, more?: JsonObject): Promise<void>;
  recount(tenant?: string): Promise<Recount>;
  records(tenant?: string): Promise<readonly LedgerRecord[]>;
  invoices(): Promise<readonly Invoice[]>;
  /** The ledger as it is exported. */
  exported(): Promise<string[]>;
  /** The last records of the ledger are lost, and others written in their place. */
  loses(count: number, others: () => Promise<void>): Promise<void>;
  /** Takes away what is older, as retention does. */
  purge(before: number): Promise<unknown>;
}

const tenantOf = (id: string): Tenant => ({ id: id as TenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'home-1', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: ['generic'], privacy: { anonymiseModelInput: true }, createdAt: new Date(JANUARY).toISOString(), updatedAt: new Date(JANUARY).toISOString() });
const by = { kind: 'staff', id: 'operator-one' } as const;

/** `stores`: the same store as one or more servers have it open, taken in turn. */
export async function office(stores: readonly StoreAdapter[] = [new MemoryStore({})]): Promise<Office> {
  const store = stores[0] as StoreAdapter;
  const time = { now: JANUARY };
  const clock = { now: () => time.now };
  const failing: Failing = { left: Infinity, how: 'before', reached: false };
  const trouble: string[] = [];
  const calls = new Map<string, JsonObject[]>();
  const billing = standIn();
  const writes = async <T>(write: () => Promise<T>): Promise<T> => {
    failing.left -= 1;
    if (failing.left >= 0) return write();
    const first = !failing.reached;
    failing.reached = true;
    if (first && failing.how === 'after') await write();
    throw new Error('the store is away');
  };
  // Where the ledgers are: another place once some of it was lost.
  let { events } = store.storage;
  const present: StoragePort['events'] = { append: (...args) => events.append(...args), read: (...args) => events.read(...args), bounds: (...args) => events.bounds(...args), trim: (...args) => events.trim(...args), subscribe: (...args) => events.subscribe(...args) } as StoragePort['events'];
  /** The store as one server has it: its writes fail when they are told to. */
  const seenBy = ({ storage: own }: StoreAdapter): StoragePort => {
    const { documents, events: log } = own === store.storage ? { ...own, events: present } : own;
    return {
      ...own,
      documents: { get: (...args) => documents.get(...args), query: (...args) => documents.query(...args), put: (...args) => writes(() => documents.put(...args)), delete: (...args) => writes(() => documents.delete(...args)) } as StoragePort['documents'],
      events: { read: (...args) => log.read(...args), bounds: (...args) => log.bounds(...args), trim: (...args) => log.trim(...args), append: (...args) => writes(() => log.append(...args)) } as StoragePort['events'],
    } as StoragePort;
  };
  const platformLogOf = ({ events: log }: StoragePort): PlatformEventLog => ({ append: (_scope, ...args) => log.append(HOME, ...args), read: (_scope, ...args) => log.read(HOME, ...args), bounds: (_scope, ...args) => log.bounds(HOME, ...args), trim: (_scope, ...args) => log.trim(HOME, ...args) });
  const signer = createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2027' }).privateKey], { clock });
  const trustOn = (on: StoragePort) => createTrust({ storage: on, signer, clock, checkpointEvery: 0, pause: async () => undefined, platformLog: platformLogOf(on) });
  const { ledger } = trustOn({ ...store.storage, events: present });
  const tenants = Object.fromEntries([SHOP, HOTEL].map(({ tenantId }) => [tenantId, tenantOf(tenantId)]));
  for (const tenant of Object.values(tenants)) await store.platform.tenants.put(platformScope(), tenant, { ifVersion: 0 });
  const inside = <T>(work: () => Promise<T>, tenant = 'demo-shop'): Promise<T> => withTenant(tenants[tenant] as Tenant, work);
  let opened = 0;
  /** The rounds of other servers while the time went by. */
  async function passed(): Promise<void> {
    const found = await store.storage.documents.get<JsonObject>(HOME, METERING, 'time');
    if (made.jumped) return;
    // A platform that has been there for longer than its first day.
    if (!found) return void (await store.storage.documents.put(HOME, METERING, 'time', { kind: 'time', time: new Date(time.now - HOUR).toISOString() }, { ifVersion: 0 }).catch(() => undefined));
    if (time.now - Date.parse(String(found.value['time'])) < 24 * HOUR) return;
    await store.storage.documents.put(HOME, METERING, 'time', { ...found.value, time: new Date(time.now - HOUR).toISOString() }, { ifVersion: found.version });
  }
  const made: Office = {
    jumped: false, passed, keepsMonths: undefined, meanwhile: undefined, store, time, failing, trouble, billing, tenants, keys: await signer.publicKeys(),
    acted: async (kind) => void (await ledger.appendPlatform(platformScope(), { type: 'platform.tested', actor: { kind, id: 'one' }, subject: 'x', data: {}, occurredAt: new Date(time.now).toISOString() })),
    onPlatform: async (type) => (await ledger.read(platformScope(), { limit: 1000 })).records.filter(({ kind, body }) => kind === 'entry' && (type === undefined || body['type'] === type)).map(({ body }) => body),
    server(own = billing) {
      const of = stores[(opened += 1) % stores.length] as StoreAdapter;
      const storage = seenBy(of);
      const trust = trustOn(storage);
      const usage = { read: async ({ tenantId }: { readonly tenantId: string }, { afterSequence = 0, limit = 100 } = {}) => {
        const other = made.meanwhile;
        made.meanwhile = undefined;
        await other?.();
        return (calls.get(tenantId) ?? []).filter(({ sequence }) => Number(sequence) > afterSequence).slice(0, limit);
      } };
      const metering = createMetering({ storage, ledger: trust.ledger, usage: usage as never, clock, home: () => HOME, onDoubt: () => void trouble.push('the clock'), onTrouble: ({ tenantId }) => void trouble.push(`limit of ${tenantId}`) });
      const deps = { storage, platform: of.platform, trust, clock, crypto: cryptoRegistry, reservedScope: () => HOME, metering, billing: own, onUsageTrouble: (what: string) => void trouble.push(what), ...(made.keepsMonths === undefined ? {} : { invoicesKeptMonths: made.keepsMonths }) } as unknown as UsageDeps;
      const billed = createTenantUsage(deps, { inside: (tenant, work) => withTenant(tenant, () => work(tenantScope(tenant.id))) });
      return { metering, usage: { ...billed, tend: async (stopped) => (await passed(), billed.tend(stopped)) }, inside: (work, tenant) => inside(() => work(metering), tenant) };
    },
    entry: (type, data, tenant = 'demo-shop') => inside(async () => void (await ledger.append(tenantScope(tenant), { type, actor: by, subject: 'x', data, occurredAt: new Date(time.now).toISOString() })), tenant),
    turn: (requestId, more = {}, tenant) => made.entry('runtime.turn.completed', { requestId, status: 'answered', channel: 'web', ...more }, tenant),
    called(cost, tenant = 'demo-shop') {
      const own = calls.get(tenant) ?? [];
      calls.set(tenant, [...own, { sequence: own.length + 1, at: new Date(time.now).toISOString(), inputTokens: 10, outputTokens: 5, cost, currency: 'USD' }]);
    },
    async plan(plan, from, more = {}) {
      const { planAt } = (await made.server().inside(({ meter }) => meter.refresh(SHOP))).state;
      await made.entry('metering.plan.set', { from, plan, over: planAt, change: `c-${planAt}`, ...more });
      // As whoever carries out the decision does.
      await made.server().inside(({ meter }) => meter.refresh(SHOP));
    },
    async recount(tenant) {
      const recounter = new Recounter();
      for (const record of await made.records(tenant)) recounter.add(record);
      return recounter.finish();
    },
    records: async (tenant = 'demo-shop') => (await inside(() => ledger.read(tenantScope(tenant), { limit: 1000 }), tenant)).records,
    exported: () => inside(async () => {
      const lines: string[] = [];
      for await (const line of ledger.export(SHOP)) lines.push(line);
      return lines;
    }),
    loses: (count, others) => inside(async () => {
      const kept = (await events.read(SHOP, LEDGER_STREAM, { limit: 1000 })).slice(0, -count);
      const { storage: { events: other } } = new MemoryStore({});
      for (const { type, data } of kept) await other.append(SHOP, LEDGER_STREAM, [{ type, data }] as never);
      events = other;
      // As two people decide it.
      const { state } = await ledger.damage(SHOP);
      await ledger.recover(SHOP, { state, reason: 'the store lost it', approvedBy: ['platform:op-1', 'platform:op-2'] });
      await others();
    }),
    purge: (before) => inside(() => ledger.purge(SHOP, { before: new Date(before).toISOString() })),
    invoices: async () => (await store.storage.documents.query<JsonObject>(HOME, INVOICES, { limit: 100 })).items.map(({ value }) => value as unknown as Invoice),
  };
  return made;
}
/** The store is back, and the time in which a stopped server could still come back is over. */
export function back({ failing, time }: Office, after = 11 * MINUTE): void {
  [failing.left, failing.reached] = [Infinity, false];
  time.now += after;
}
export function onlyOne<T>(items: readonly T[], what: string): T {
  assert.equal(items.length, 1, `one ${what}`);
  return items[0] as T;
}
