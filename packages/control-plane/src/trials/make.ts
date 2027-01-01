/**
 * Making a trial, step by step. Each step looks first and writes over what was there, so that
 * whoever comes after a stop, the same person or another server, goes on from the same point. The
 * tenant is out of service until all of it is there. See decision 0128.
 */
import { ErrorCodes, PlatformError, isoTimestamp, platformScope, tenantScope, withTenant, type IsoTimestamp, type JsonObject, type Principal, type Tenant, type TenantId, type TenantScope } from '@ameen/kernel';
import { PLAN_SET, periodOf } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import type { PlanVersion } from '../metering/plans.js';
import type { Catalogue } from '../platform/plans.js';
import { checkServed } from '../platform/tenant-record.js';
import { isConflict, type Book, type TrialRecord } from './records.js';
import type { SignUpSettings } from './settings.js';

/** The change that gives a trial its plan. */
export const TRIAL_PLAN = 'trial';
export const TRIAL_OPENED = 'platform.trial.opened';

/** What makes and ends trials when no person does. It holds roles only inside the one trial it is making. */
export const byItself = (tenantId: TenantId, clock: ControlPlaneDeps['clock'], roles: readonly string[] = []): Principal => Object.freeze({ kind: 'system', id: 'sign-up', tenantId, authLevel: 'authenticated', roles, scopes: [], authenticatedAt: isoTimestamp(clock) });

/** Somebody else, or a stop that is over, had written it already. */
async function unlessThere(write: () => Promise<unknown>): Promise<void> {
  await write().catch((error: unknown) => {
    if (!isConflict(error)) throw error;
  });
}

function tenantOf({ region, packs }: ControlPlaneDeps, id: TenantId, { pack, locale, madeAt, endsAt }: TrialRecord): Tenant {
  const loaded = packs.find((one) => one.id === pack);
  const home = region ?? 'local';
  const at = madeAt as IsoTimestamp;
  return {
    // Nothing a visitor wrote is in it, so that no trial can pass for somebody.
    id, displayName: `Trial ${id.slice(6, 10)}`, mode: 'demo', status: 'provisioning', residency: { restrict: region !== undefined, home, allowed: [] },
    autonomyCeiling: 'L3', defaultLocale: locale, locales: [...new Set([locale, ...(loaded?.content.manifest.locales ?? [])])], packIds: [pack], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, trial: { endsAt: endsAt as IsoTimestamp },
  };
}

async function givePlan({ trust, clock }: ControlPlaneDeps, scope: TenantScope, plan: PlanVersion): Promise<void> {
  const data = { from: periodOf(clock.now()), plan, change: TRIAL_PLAN, over: 0 } as unknown as JsonObject;
  await trust.ledger.appendOnce(scope, { type: PLAN_SET, actor: { kind: 'system', id: 'sign-up' }, subject: 'settings:plan', data, occurredAt: isoTimestamp(clock) }, { after: 0, isSame: ({ body }) => body['type'] === PLAN_SET });
}

async function giveRules({ policy, packs }: ControlPlaneDeps, scope: TenantScope, pack: string, by: Principal): Promise<void> {
  const rules = packs.find(({ id }) => id === pack)?.content.rules;
  if (!rules || (await policy.ruleSets.active(scope))) return;
  await unlessThere(() => policy.ruleSets.store(scope, rules, by));
  await unlessThere(() => policy.ruleSets.bootstrap(scope, String(rules['version']), by));
  if (!(await policy.ruleSets.active(scope))) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: the rules of the trial are not in force');
}

/** No route has this name, and a day has no tokens: each alone keeps every model away. */
const NO_MODEL = Object.freeze({ allowedRoutes: ['no-route-for-trials'], budgets: { daily: { tokens: 0 } } });
/** Without a word from the operator no model is asked: what one costs is theirs to pay. */
async function limitModels({ models }: ControlPlaneDeps, { models: wanted }: SignUpSettings, scope: TenantScope, by: Principal): Promise<void> {
  if (wanted === 'offline' || (await models.settings.get(scope)).version > 0) return;
  const settings = wanted ? { allowedRoutes: wanted.routes, budgets: { daily: { tokens: wanted.dailyTokens } } } : NO_MODEL;
  await unlessThere(() => models.settings.put(scope, settings, { by, ifVersion: 0 }));
}

/**
 * Goes on until the trial is in service. Says `false` when it was given up meanwhile, for example
 * because nobody had gone on with it for too long.
 */
export async function makeTrial(deps: ControlPlaneDeps, settings: SignUpSettings, { book, catalogue }: { readonly book: Book; readonly catalogue: Catalogue }, name: string): Promise<boolean> {
  const { platform, clock, trust } = deps;
  const { tenantId } = tenantScope(name);
  const isMine = (record: TrialRecord): TrialRecord | undefined => (record.state === 'making' ? { ...record, touchedAt: isoTimestamp(clock) } : undefined);
  const record = await book.records.change(name, isMine);
  if (!record) return (await book.records.get(name))?.value.state === 'open';
  await checkServed(deps, [record.pack]);
  const plan = await catalogue.get(record.plan.id, record.plan.version);
  if (!plan) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: the plan for trials is not there');
  await unlessThere(() => platform.tenants.put(platformScope(), tenantOf(deps, tenantId, record), { ifVersion: 0 }));
  const known = await platform.tenants.get(platformScope(), tenantId);
  if (!known || (known.tenant.status !== 'provisioning' && known.tenant.status !== 'active')) return false;
  await withTenant(known.tenant, async () => {
    const scope = tenantScope(name);
    const by = byItself(tenantId, clock, ['tenant_admin', 'engineer', 'risk']);
    await givePlan(deps, scope, plan);
    await giveRules(deps, scope, record.pack, by);
    await limitModels(deps, settings, scope, by);
  });
  const subject = `tenant:${name}`;
  const data = { pack: record.pack, plan: record.plan, endsAt: record.endsAt };
  await trust.ledger.appendOnce(platformScope(), { type: TRIAL_OPENED, actor: { kind: 'system', id: 'sign-up' }, subject, data, occurredAt: isoTimestamp(clock) }, { after: record.after, isSame: ({ body }) => body['type'] === TRIAL_OPENED && body['subject'] === subject });
  // Asked once more: whoever gave it up has said so there first, and takes what is in service out of it again.
  if (!(await book.records.change(name, isMine)) && (await book.records.get(name))?.value.state !== 'open') return false;
  if (known.tenant.status === 'provisioning') await unlessThere(() => platform.tenants.put(platformScope(), { ...known.tenant, status: 'active', updatedAt: isoTimestamp(clock) }, { ifVersion: known.version }));
  await book.records.change(name, (one) => (one.state === 'making' ? { ...one, state: 'open' } : undefined));
  return (await book.records.get(name))?.value.state === 'open';
}
