/**
 * The plans of the deployment, and which of them a tenant has. Both are decided by two people. A
 * version of a plan never changes, and a tenant is given a version with its whole content: so
 * nothing anybody does to the catalogue changes what a tenant agreed to.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, type JsonObject, type TenantScope } from '@ameen/kernel';
import { detectPersonalData } from '@ameen/model-gateway';
import type { ChangeKind } from '@ameen/policy';
import { PLAN_SET, isPeriod, openPeriod, planFor, type CountState } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';
import { readPlan, type PlanVersion } from '../metering/plans.js';
import { TWO, conflict, readAbout, sameTenant, type PlatformKinds } from './kinds.js';
import type { Tenants } from './tenants.js';

export const PLAN_KIND = 'platform.plan.set';
export const TENANT_PLAN = 'platform.tenant.plan';
/** Collection of the platform's own scope. */
export const PLANS = 'control.plans';
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,63}$/;

type Deps = Pick<ControlPlaneDeps, 'storage' | 'reservedScope' | 'clock' | 'trust' | 'metering'>;

export interface Catalogue {
  list(): Promise<readonly PlanVersion[]>;
  /** The newest version of a plan, or none. */
  newest(id: string): Promise<PlanVersion | undefined>;
  get(id: string, version: number): Promise<PlanVersion | undefined>;
  add(plan: PlanVersion, changeId: string): Promise<void>;
}

export function createCatalogue({ storage: { documents }, reservedScope, clock }: Pick<Deps, 'storage' | 'reservedScope' | 'clock'>): Catalogue {
  const home = (): TenantScope => reservedScope(platformScope());
  const nameOf = (id: string, version: number): string => `${id}:v${version}`;
  const query = async (more: object): Promise<PlanVersion[]> => (await documents.query<JsonObject>(home(), PLANS, more)).items.map(({ value }) => value['plan'] as unknown as PlanVersion);
  return {
    list: () => query({ orderBy: { field: 'at', direction: 'desc' }, limit: 100 }),
    newest: async (id) => (await query({ where: { planId: id }, orderBy: { field: 'version', direction: 'desc' }, limit: 1 }))[0],
    get: async (id, version) => (await documents.get<JsonObject>(home(), PLANS, nameOf(id, version)))?.value['plan'] as unknown as PlanVersion | undefined,
    async add(plan, changeId) {
      const { id, version } = plan;
      await documents.put(home(), PLANS, nameOf(id, version), { planId: id, version, plan, changeId, at: isoTimestamp(clock) } as unknown as JsonObject, { ifVersion: 0 }).catch(async (error: unknown) => {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
        // Carried out again after it was interrupted: it is there already.
        if ((await documents.get<JsonObject>(home(), PLANS, nameOf(id, version)))?.value['changeId'] !== changeId) throw conflict('there is this version already');
      });
    },
  };
}

function planKind(catalogue: Catalogue): ChangeKind {
  const read = (payload: JsonObject): PlanVersion => {
    only(payload, 'plan', 'version');
    if (!Number.isSafeInteger(payload['version']) || (payload['version'] as number) < 1) throw invalid('this is not a change of this kind');
    return { ...readPlan(payload['plan']), version: payload['version'] as number };
  };
  return {
    kind: PLAN_KIND, ...TWO,
    subjectOf: (payload) => (({ id, version }) => `plan:${id}/v${version}`)(read(payload)),
    async permits(_scope, _who, payload) {
      const { id, version } = read(payload);
      if (((await catalogue.newest(id))?.version ?? 0) + 1 !== version) throw conflict('the plan was changed since this was asked for');
    },
    apply: async (_scope, { id: changeId, payload }) => catalogue.add(read(payload), changeId),
  };
}

/** What a tenant is to have, from when, and over which decision. */
interface Assigned {
  readonly plan: { readonly id: string; readonly version: number } | null;
  readonly from: string;
  readonly account: string | null;
  /** The record of the tenant's ledger that decided it last. */
  readonly over: number;
}
export function checkAssigned(value: JsonObject): Assigned {
  const { plan, from, account, over } = value;
  const named = plan as JsonObject | null;
  if (named !== null && (typeof named !== 'object' || typeof named['id'] !== 'string' || !Number.isSafeInteger(named['version']))) throw invalid('the plan is named by its id and its version');
  if (!isPeriod(from)) throw invalid('from is a month, such as 2027-02');
  if (!Number.isSafeInteger(over)) throw invalid('this is not a change of this kind');
  if (account !== null && (typeof account !== 'string' || !ACCOUNT.test(account))) throw invalid('the account is a short reference of letters and digits');
  // The number of a card belongs nowhere here, and somebody may still paste one.
  if (account !== null && (/(?:\d[ ./:_-]?){13,}/.test(account) || detectPersonalData(account).some(({ kind }) => kind === 'CARD'))) throw invalid('the account looks like the number of a card; name the reference of the customer in the billing system');
  return { plan: named === null ? null : { id: named['id'] as string, version: named['version'] as number }, from, account, over: over as number };
}

function assignKind(deps: Deps, tenants: Tenants, catalogue: Catalogue): ChangeKind & { readonly look: PlatformKinds['contents'][string]['look'] } {
  const { metering: { meter }, trust, clock } = deps;
  const read = (payload: JsonObject) => {
    only(payload, 'tenantId', 'madeAt', 'plan', 'from', 'account', 'over');
    return { about: readAbout(tenants, payload), ...checkAssigned(payload) };
  };
  const planOf = async ({ plan }: Assigned): Promise<PlanVersion | null> => {
    if (plan === null) return null;
    const found = await catalogue.get(plan.id, plan.version);
    if (!found) throw conflict('there is no such version of a plan');
    return found;
  };
  const counted = async (scope: TenantScope): Promise<CountState> => {
    const { state, complete } = await meter.refresh(scope, 100);
    if (!complete) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: the usage of this tenant is still being counted');
    return state;
  };
  const fits = (state: CountState, { over, from }: Assigned): void => {
    if (state.planAt !== over) throw conflict('the plan of the tenant was changed since this was asked for');
    if (from < (openPeriod(state) ?? from)) throw conflict('the month it was to begin with is closed');
  };
  return {
    kind: TENANT_PLAN, ...TWO,
    subjectOf: (payload) => `tenant:${read(payload).about.id}/plan`,
    async permits(_scope, _who, payload) {
      const { about, ...wanted } = read(payload);
      await planOf(wanted);
      const { tenant } = await sameTenant(tenants, about);
      await tenants.inside(tenant, async (scope) => fits(await counted(scope), wanted));
    },
    async apply(_scope, { id: change, payload, appliedBy }) {
      const { about, ...wanted } = read(payload);
      const plan = await planOf(wanted);
      const { tenant } = await sameTenant(tenants, about);
      await tenants.inside(tenant, async (scope) => {
        const before = await counted(scope);
        // Carried out again after it was interrupted: it is on the ledger, and holds.
        if (before.plans.at(-1)?.change === change) return;
        fits(before, wanted);
        const data = { from: wanted.from, plan, ...(wanted.account === null ? {} : { account: wanted.account }), change, over: wanted.over } as unknown as JsonObject;
        await trust.ledger.append(scope, { type: PLAN_SET, actor: appliedBy, subject: 'settings:plan', data, occurredAt: isoTimestamp(clock) });
        // Two decisions at the same time are both on the ledger, and the first of them holds.
        if ((await counted(scope)).plans.at(-1)?.change !== change) throw conflict('the plan of the tenant was changed since this was asked for');
      });
    },
    async look(payload) {
      const { about, ...wanted } = read(payload);
      const known = await sameTenant(tenants, about).catch(() => undefined);
      if (!known) return undefined;
      const plan = wanted.plan === null ? null : ((await catalogue.get(wanted.plan.id, wanted.plan.version)) ?? null);
      const state = await tenants.inside(known.tenant, (scope) => meter.last(scope));
      const current = planFor(state, wanted.from);
      return { current: current ? { plan: current.plan, from: current.from, account: current.account ?? null } : null, wanted: { plan: plan as unknown as JsonObject | null, from: wanted.from, account: wanted.account }, ...(state.planAt === wanted.over ? {} : { outdated: true as const }) };
    },
  };
}

export function planKinds(deps: Deps, tenants: Tenants): Pick<PlatformKinds, 'kinds' | 'contents'> & { readonly catalogue: Catalogue } {
  const catalogue = createCatalogue(deps);
  const { look, ...assign } = assignKind(deps, tenants, catalogue);
  return {
    catalogue,
    kinds: [planKind(catalogue), assign],
    contents: {
      [PLAN_KIND]: { reads: ['platform.tenants.read'], look: async (payload) => {
        const wanted = payload['plan'] as JsonObject;
        const current = await catalogue.newest(String(wanted['id']));
        return { current: current ?? null, wanted: { ...wanted, version: payload['version'] ?? null }, ...((current?.version ?? 0) + 1 === payload['version'] ? {} : { outdated: true }) };
      } },
      [TENANT_PLAN]: { reads: ['platform.tenants.read'], look },
    },
  };
}
