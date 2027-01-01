/**
 * Invoices, made of closed periods and kept by the platform, so that they outlive the tenant. Each
 * step is written down before the next is taken, over the version that was read: a process that
 * stops leaves an invoice that says where it is, and of two servers one goes on. What goes on
 * record is kept with the invoice until the ledger has it, so no change is without its entry.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, type ActorRef, type BillingInvoice, type BillingPort, type BillingState, type Digest, type JsonObject, type StoragePort, type Tenant, type TenantScope } from '@ameen/kernel';
import { periodOf, type Figures } from '@ameen/trust';
import { allOf, type ControlPlaneDeps } from '../deps.js';
import { shortDigest } from '../kinds.js';
import type { Tenants } from '../platform/tenants.js';
import { METERING, type Meter } from './meter.js';
import { linesOf, type Plan } from './plans.js';

/** Collection of the platform's own scope. */
export const INVOICES = 'control.invoices';
/** After this long an invoice that was being sent is taken to have been left by a server that stopped. */
export const SENDING_MS = 10 * 60_000;
/** Between two looks at one that is not settled. */
const LOOK_MS = 3_600_000;
const SYSTEM: ActorRef = Object.freeze({ kind: 'system', id: 'control-plane.billing' });
/** What a person may say of an invoice. */
export const SAID: readonly BillingState[] = Object.freeze(['accepted', 'paid', 'refused', 'not_known'] as const);

type Step = 'made' | 'sending' | BillingState;
/** What the invoice was made of, for the operator to send on. What models cost is the operator's own, and is in no part of an invoice. */
export type Billed = Omit<Figures, 'models'>;
const billed = ({ models: _models, ...rest }: Figures): Billed => rest;

interface Entry {
  readonly type: string;
  readonly data: JsonObject;
  readonly by: ActorRef;
  /** The last record of the platform's ledger before this was to be written: from there on it is looked for. */
  readonly after: number;
}
export interface Invoice {
  readonly invoice: BillingInvoice;
  readonly plan: { readonly id: string; readonly version: number };
  /** When the tenant was made: an id can be given again. */
  readonly madeAt: string;
  readonly figures: Billed;
  /** The record of the tenant's ledger that closed the period. */
  readonly closing: { readonly sequence: number; readonly hash: Digest };
  readonly state: Step;
  readonly at: string;
}
interface Kept extends Invoice {
  /** The state the tenant's own copy has. */
  readonly told: Step | null;
  /** What is not on the ledger yet. */
  readonly entry: Entry | null;
  /** Its time is over: once that is on the ledger it is removed. */
  readonly leaves?: true;
}
interface Held {
  readonly kept: Kept;
  readonly version: number;
}

export interface Invoices {
  /** Makes the invoices of the closed periods of a tenant that have none. Not within its flow. */
  make(tenant: Tenant): Promise<void>;
  /** Goes on with everything that is under way, at most so many. */
  sweep(): Promise<void>;
  list(options: { readonly limit: number; readonly cursor?: string }): Promise<{ readonly items: readonly Invoice[]; readonly cursor?: string }>;
  get(id: string): Promise<Invoice>;
  /** What a person says became of it. */
  say(id: string, state: string, by: ActorRef, reason: string): Promise<Invoice>;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

export type InvoiceDeps = Pick<ControlPlaneDeps, 'storage' | 'trust' | 'clock' | 'crypto' | 'reservedScope' | 'platform' | 'invoicesKeptMonths'> & {
  readonly billing: BillingPort;
  readonly onTrouble: (what: string, error: unknown) => void;
  readonly inside: Tenants['inside'];
  readonly closed: Meter['closed'];
  /** The time by which a month is over, and with it the time of an old invoice. */
  readonly overBy: () => Promise<number>;
};
const missing = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such invoice');

class Book implements Invoices {
  readonly #deps: InvoiceDeps;
  readonly #documents: StoragePort['documents'];

  constructor(deps: InvoiceDeps) {
    this.#deps = deps;
    this.#documents = deps.storage.documents;
  }

  get #home(): TenantScope {
    return this.#deps.reservedScope(platformScope());
  }
  get #now(): string {
    return isoTimestamp(this.#deps.clock);
  }

  /** Whether there is still something for us to do. Kept with it, so that finished ones are never read again. */
  #isOpen({ state, told, entry, leaves }: Kept): boolean {
    return leaves === true || entry !== null || told !== state || state === 'made' || state === 'sending' || (this.#deps.billing.sends && (state === 'accepted' || state === 'not_known'));
  }

  async #put(kept: Kept, version: number): Promise<Held> {
    const { invoice: { id, period, customer } } = kept;
    const written = await this.#documents.put(this.#home, INVOICES, id, { ...kept, tenantId: customer.key, period, open: this.#isOpen(kept) } as unknown as JsonObject, { ifVersion: version });
    return { kept, version: written.version };
  }
  async #find(id: string): Promise<Held | undefined> {
    const found = await this.#documents.get<JsonObject>(this.#home, INVOICES, id);
    return found && { kept: found.value as unknown as Kept, version: found.version };
  }

  async #entry(type: string, by: ActorRef, data: JsonObject): Promise<Entry> {
    const { bounds } = await this.#deps.trust.ledger.read(platformScope(), { limit: 1 });
    return { type, by, data, after: bounds.last };
  }
  /** The entry first is with the invoice, then on the ledger, then no longer with the invoice. An invoice has one entry to be written at a time, so any of it that came after is this one. */
  async #recorded(held: Held): Promise<Held> {
    const { entry, invoice: { id } } = held.kept;
    if (!entry) return held;
    await this.#deps.trust.ledger.appendOnce(platformScope(), { type: entry.type, actor: entry.by, subject: `invoice:${id}`, data: entry.data, occurredAt: this.#now }, { after: entry.after, isSame: ({ body }) => body['type'] === entry.type && body['subject'] === `invoice:${id}` });
    return this.#put({ ...held.kept, entry: null }, held.version);
  }
  async #moved(held: Held, state: Step, by: ActorRef = SYSTEM, more: JsonObject = {}): Promise<Held> {
    const { kept } = held;
    const entry = kept.state === state && Object.keys(more).length === 0 ? null : await this.#entry('billing.invoice.moved', by, { invoice: kept.invoice.id, tenantId: kept.invoice.customer.key, from: kept.state, to: state, ...more });
    return this.#recorded(await this.#put({ ...kept, state, at: this.#now, entry }, held.version));
  }

  /** The tenant sees how its invoice stands. A tenant that is gone, or another with its id, is told nothing. */
  async #tell(held: Held): Promise<Held> {
    const { kept } = held;
    const { invoice: { id, period, customer, total, currency }, madeAt, state, at } = kept;
    if (kept.told === state) return held;
    const found = await this.#deps.platform.tenants.get(platformScope(), customer.key as Tenant['id']);
    if (found && found.tenant.createdAt === madeAt && found.tenant.status !== 'deleted') {
      const copy = { kind: 'invoice', id, period, state, at, total, currency, step: held.version };
      await this.#deps.inside(found.tenant, async (scope) => {
        const there = await this.#documents.get<JsonObject>(scope, METERING, `invoice:${period}`);
        // Whoever was slow does not put an earlier state over a later one.
        if (Number(there?.value['step'] ?? 0) < held.version) await this.#documents.put(scope, METERING, `invoice:${period}`, copy, { ifVersion: there?.version ?? 0 });
      });
    }
    return this.#put({ ...kept, told: state }, held.version);
  }

  async #send(held: Held): Promise<Held> {
    const mine = await this.#moved(held, 'sending');
    return this.#moved(mine, await this.#deps.billing.send(platformScope(), mine.kept.invoice));
  }

  /** One step after the other, for as long as there is one to take now. */
  async #goOn(from: Held): Promise<void> {
    let held = await this.#recorded(from);
    if (held.kept.leaves) return void (await this.#documents.delete(this.#home, INVOICES, held.kept.invoice.id, { ifVersion: held.version }));
    const { state, at } = held.kept;
    const since = this.#deps.clock.now() - Date.parse(at);
    if (state === 'made') held = await this.#send(held);
    else if (state === 'sending' && since >= SENDING_MS) {
      // Somebody was sending it and stopped. It may have arrived: it is looked up first, and sent again only under the same id.
      const found = await this.#deps.billing.lookUp(platformScope(), held.kept.invoice.id);
      held = found === 'not_known' ? await this.#send(held) : await this.#moved(held, found);
    } else if (this.#deps.billing.sends && (state === 'accepted' || state === 'not_known') && since >= LOOK_MS) held = await this.#moved(held, await this.#deps.billing.lookUp(platformScope(), held.kept.invoice.id));
    await this.#tell(held);
  }

  /** The first month whose invoices are still kept. Without a rule of the operator that is every one. */
  async #keptFrom(): Promise<string> {
    const { invoicesKeptMonths: months, overBy } = this.#deps;
    if (months === undefined) return '';
    const now = new Date(await overBy());
    return periodOf(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
  }

  /** Removes what the operator does not keep any longer, whatever became of it. One that is still on its way, or whose entry is not on the ledger, stays until it is. */
  async #tidy(): Promise<void> {
    const from = await this.#keptFrom();
    let cursor: string | undefined;
    for (let more = from !== ''; more; more = cursor !== undefined) {
      const page = await this.#documents.query<JsonObject>(this.#home, INVOICES, { orderBy: { field: 'period', direction: 'asc' }, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      const old = page.items.filter(({ value }) => String(value['period']) < from);
      cursor = old.length === page.items.length ? page.cursor : undefined;
      for (const { value, version } of old) {
        const kept = value as unknown as Kept;
        if (kept.entry !== null || kept.leaves || kept.state === 'made' || kept.state === 'sending') continue;
        const { id, period, customer } = kept.invoice;
        const entry = await this.#entry('billing.invoice.removed', SYSTEM, { invoice: id, tenantId: customer.key, period });
        await this.#goOn(await this.#put({ ...kept, entry, leaves: true }, version));
      }
    }
  }

  async make(tenant: Tenant): Promise<void> {
    // A trial has a plan for its limits, and is nobody's customer.
    if (tenant.trial) return;
    const closed = await this.#deps.inside(tenant, (scope) => this.#deps.closed(scope));
    const from = await this.#keptFrom();
    for (const { period, sequence, hash, figures, set } of closed) {
      // One whose time is over was removed, and is not made again.
      if (!set?.plan || period < from) continue;
      const id = `inv-${shortDigest(this.#deps, [tenant.id, tenant.createdAt, period]).toLowerCase()}`;
      if (await this.#find(id)) continue;
      const plan = set.plan as unknown as Plan & { readonly version: number };
      const lines = linesOf(plan, figures);
      const invoice: BillingInvoice = { id, customer: { key: tenant.id, name: tenant.displayName, ...(set.account === undefined ? {} : { account: set.account }) }, period, ...lines };
      const data = { invoice: id, tenantId: tenant.id, period, plan: { id: plan.id, version: plan.version }, currency: lines.currency, total: lines.total, figures: billed(figures), closing: { sequence, hash } } as unknown as JsonObject;
      const kept: Kept = { invoice, plan: { id: plan.id, version: plan.version }, madeAt: tenant.createdAt, figures: billed(figures), closing: { sequence, hash }, state: 'made', at: this.#now, told: null, entry: await this.#entry('billing.invoice.made', SYSTEM, data) };
      await this.#put(kept, 0).then((held) => this.#recorded(held)).catch((error: unknown) => {
        // Another server made the same one, and goes on with it.
        if (!isConflict(error)) throw error;
      });
    }
  }

  async sweep(): Promise<void> {
    // All of them first, a page at a time: those that only wait must not stand before those that can go on.
    const open = await allOf((cursor) => this.#documents.query<JsonObject>(this.#home, INVOICES, { where: { open: true }, limit: 100, ...(cursor === undefined ? {} : { cursor }) }), 20_000);
    for (const { value, version } of open) {
      await this.#goOn({ kept: value as unknown as Kept, version }).catch((error: unknown) => {
        if (!isConflict(error)) this.#deps.onTrouble(`invoice ${(value as unknown as Kept).invoice.id}`, error);
      });
    }
    await this.#tidy().catch((error: unknown) => {
      if (!isConflict(error)) this.#deps.onTrouble('invoices whose time is over', error);
    });
  }

  async list(options: { readonly limit: number; readonly cursor?: string }): Promise<{ readonly items: readonly Invoice[]; readonly cursor?: string }> {
    const { items, cursor } = await this.#documents.query<JsonObject>(this.#home, INVOICES, { orderBy: { field: 'period', direction: 'desc' }, ...options });
    return { items: items.map(({ value }) => shown(value as unknown as Kept)), ...(cursor === undefined ? {} : { cursor }) };
  }

  async get(id: string): Promise<Invoice> {
    const held = await this.#find(id);
    if (!held) throw missing();
    return shown(held.kept);
  }

  async say(id: string, state: string, by: ActorRef, reason: string): Promise<Invoice> {
    const held = await this.#find(id);
    if (!held) throw missing();
    if (!(SAID as readonly string[]).includes(state)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `control plane: an invoice is ${SAID.join(', ')}`);
    if (held.kept.state === 'made' || held.kept.state === 'sending') throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this invoice is still being handed over');
    const next = await this.#recorded(held).then((one) => this.#moved(one, state as BillingState, by, { reason }));
    await this.#tell(next).catch((error: unknown) => this.#deps.onTrouble(`invoice ${id}`, error));
    return shown(next.kept);
  }
}

export const createInvoices = (deps: InvoiceDeps): Invoices => new Book(deps);

/** Without what is only for going on with it. */
function shown({ invoice, plan, madeAt, figures, closing, state, at }: Kept): Invoice {
  return { invoice, plan, madeAt, figures, closing, state, at };
}
