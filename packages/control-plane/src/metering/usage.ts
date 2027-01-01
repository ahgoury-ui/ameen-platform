/** What a tenant used, as it is shown: to the tenant without what models cost the operator, and to the operator with it. */
import { platformScope, type BillingPort, type JsonObject, type Tenant, type TenantScope } from '@ameen/kernel';
import { addAmounts } from '@ameen/model-gateway';
import type { CountState, Figures, PlanSet } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import type { Tenants } from '../platform/tenants.js';
import { createInvoices, type Invoices } from './invoices.js';
import { METERING, runningOf } from './meter.js';
import { FEATURES, linesOf, standingOf, usedOf, type Plan, type PlanVersion } from './plans.js';

export interface TenantUsage {
  readonly invoices: Invoices;
  /** Everything that is to be done about usage and invoices, for every tenant there is, in service or not. Outside every flow. */
  tend(stopped?: () => boolean): Promise<void>;
  /** Closes the count of a tenant for good and makes its last invoice. */
  settle(tenant: Tenant): Promise<void>;
  /** The plan and the period that runs. */
  now(scope: TenantScope): Promise<JsonObject>;
  /** The closed periods with their lines, newest first, and how their invoices stand. */
  periods(scope: TenantScope): Promise<JsonObject>;
  /** One tenant in one line, for the operator. */
  overview(tenant: Tenant): Promise<JsonObject>;
}

export interface UsageDeps extends ControlPlaneDeps {
  readonly billing: BillingPort;
}

const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;
/** What a model costs is a cost of the operator and no price of the tenant: it is in none of its pages about the plan. */
const withoutModels = (all: Figures): object => {
  const { models: _models, ...rest } = all;
  return { ...rest, voiceMinutes: usedOf(all, 'voiceMinutes'), callMinutes: usedOf(all, 'callMinutes') };
};
const channelsOf = ({ messages }: Figures): readonly object[] => Object.entries(messages).map(([channel, count]) => ({ channel, messages: count }));
/** What the calls to models of a period add up to: the statement about them may be in parts. */
function modelsOf({ models }: Figures): object {
  const sum = (name: 'calls' | 'inputTokens' | 'outputTokens' | 'unpriced'): number => models.reduce((total, part) => total + part[name], 0);
  const costs: Record<string, string> = {};
  for (const part of models) for (const [currency, cost] of Object.entries(part.costs)) costs[currency] = addAmounts(costs[currency] ?? '0', cost);
  return { calls: sum('calls'), inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), unpriced: sum('unpriced'), costs: Object.entries(costs).map(([currency, cost]) => `${cost} ${currency}`) };
}
const planOf = (set: PlanSet | undefined | null): PlanVersion | undefined => (set?.plan ? (set.plan as unknown as PlanVersion) : undefined);

function measuresOf(plan: Plan, figures: Figures): readonly object[] {
  return Object.entries(plan.measures).map(([measure, { included, above }]) => ({
    measure, used: usedOf(figures, measure), included, then: above === 'stop' ? 'stop' : 'charge', ...(above === 'stop' ? {} : { price: above.price }), standing: standingOf(plan, figures, measure),
  }));
}
/** The plan in force, and those that were decided on and begin later. */
const plansOf = (state: CountState, period: string): { readonly current: PlanSet | undefined; readonly later: readonly PlanSet[] } => ({ current: state.plans.findLast(({ from }) => from <= period), later: state.plans.filter(({ from }) => from > period) });

async function overviewOf({ metering: { meter }, clock, voice, whatsapp, calls }: UsageDeps, tenant: Tenant, scope: TenantScope): Promise<JsonObject> {
  const state = await meter.last(scope);
  const { period, figures } = runningOf(state, clock.now());
  const { current, later } = plansOf(state, period);
  const named = (set: PlanSet | undefined): object | null => ((plan) => (plan ? { id: plan.id, version: plan.version } : null))(planOf(set));
  const plan = planOf(current);
  const on = { voice: (await voice.settings.view(scope)).on, whatsapp: (await whatsapp.settings.view(scope)).on, calls: (await calls.settings.view(scope)).on };
  const [closed] = await meter.closed(scope, 1);
  return json({
    tenantId: tenant.id, name: tenant.displayName, status: tenant.status, period, figures: withoutModels(figures), measures: plan ? measuresOf(plan, figures) : [],
    plan: plan ? { ...named(current), from: current?.from } : null, account: (plan && current?.account) ?? null, later: later.map((set) => ({ from: set.from, plan: named(set) })),
    // What is on although the plan has it not: it was on when the plan came, and nobody is cut off by that.
    beyondPlan: plan ? FEATURES.filter((feature) => on[feature] && !plan.features.includes(feature)) : [],
    lastClosed: closed ? { period: closed.period, models: modelsOf(closed.figures) } : null,
  });
}

export function createTenantUsage(deps: UsageDeps, tenants: Pick<Tenants, 'inside'>): TenantUsage {
  const { metering, platform, clock, storage: { documents } } = deps;
  const { meter } = metering;
  const onTrouble = (what: string, error: unknown): void => deps.onUsageTrouble(what, error);
  const invoices = createInvoices({ ...deps, onTrouble, inside: tenants.inside, closed: (scope) => meter.closed(scope), overBy: metering.time.now });

  async function tendOne(tenant: Tenant, overBy: number): Promise<void> {
    await tenants.inside(tenant, (scope) => metering.tend(scope, overBy));
    await invoices.make(tenant);
  }
  async function invoicesOf(scope: TenantScope): Promise<ReadonlyMap<string, JsonObject>> {
    const { items } = await documents.query<JsonObject>(scope, METERING, { where: { kind: 'invoice' }, orderBy: { field: 'period', direction: 'desc' }, limit: 24 });
    return new Map(items.map(({ value: { kind: _kind, step: _step, ...invoice } }) => [String(invoice['period']), invoice]));
  }

  return Object.freeze({
    invoices,
    async tend(stopped = () => false) {
      await metering.time.round().catch((error: unknown) => onTrouble('the time by which months are closed', error));
      const overBy = await metering.time.now();
      let cursor: string | undefined;
      const own = deps.reservedScope(platformScope()).tenantId;
      do {
        const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
        for (const tenant of page.items) {
          if (stopped()) return;
          // One in trouble does not keep the others from being counted.
          if (tenant.id !== own && tenant.status !== 'provisioning' && tenant.status !== 'deleted') await tendOne(tenant, overBy).catch((error: unknown) => onTrouble(`tenant ${tenant.id}`, error));
        }
        cursor = page.cursor;
      } while (cursor !== undefined);
      await invoices.sweep();
    },
    async settle(tenant) {
      const overBy = await metering.time.last();
      await tenants.inside(tenant, (scope) => meter.close(scope, { overBy, final: true }));
      await invoices.make(tenant);
    },
    async now(scope) {
      const { state, complete } = await meter.refresh(scope);
      const { period, figures, ends } = runningOf(state, clock.now());
      const { current, later } = plansOf(state, period);
      const plan = planOf(current);
      return json({ plan: plan ?? null, since: plan ? current?.from : null, later: later.map((set) => ({ from: set.from, plan: planOf(set) ?? null })), period, ends, complete, figures: withoutModels(figures), channels: channelsOf(figures), measures: plan ? measuresOf(plan, figures) : [], ...(plan ? { soFar: linesOf(plan, figures) } : {}) });
    },
    async periods(scope) {
      const made = await invoicesOf(scope);
      const items = (await meter.closed(scope)).map(({ period, closedAt, sequence, figures, set }) => {
        const plan = planOf(set);
        return { period, closedAt, record: sequence, figures: withoutModels(figures), plan: plan ? { id: plan.id, version: plan.version, title: plan.title } : null, bill: plan ? linesOf(plan, figures) : null, invoice: made.get(period) ?? null };
      });
      // Once more line by line, as an invoice has them.
      return json({ items, lines: items.flatMap(({ period, bill }) => (bill?.lines ?? []).map((line) => ({ period, currency: bill?.currency, ...line }))) });
    },
    overview: async (tenant) => tenants.inside(tenant, (scope) => overviewOf(deps, tenant, scope)),
  } satisfies TenantUsage);
}
