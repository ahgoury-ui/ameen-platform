/**
 * The pass to propose changes (planned actions). It is no paper that is handed out and kept: it is
 * looked up each time it is asked for, in the inventory and in the signed report of that model as
 * it is stored now. A model has it while it serves everybody and its last offline report is
 * validly signed, passed, and about this very model, this engine and every pack the tenant has.
 * Whatever cannot be read or checked is a no.
 */
import { canonicalJson, tenantIdOf, type ActionDef, type JsonValue, type ProposalGatePort, type Tenant, type TenantScope } from '@ameen/kernel';
import type { Examined } from './examined.js';
import { createOutside, offlineOf, type LifecycleDeps } from './trial.js';
import type { ModelEntry } from './types.js';

const same = (one: ActionDef, other: ActionDef): boolean => canonicalJson(one as unknown as JsonValue) === canonicalJson(other as unknown as JsonValue);

/** The packs a model passed with, by a report that holds as it is stored now. Nothing of this is kept: a report that is changed later no longer holds. */
async function packsPassed({ shelf, options }: LifecycleDeps, entry: ModelEntry): Promise<ReadonlySet<string>> {
  const ref = offlineOf(entry);
  const report = ref?.passed ? await shelf.sound(ref, { rollout: entry.id, fingerprint: entry.fingerprint }) : undefined;
  if (!report?.passed || report.engine !== options.engine) return new Set();
  return new Set(report.packs?.filter(({ passed }) => passed).map(({ pack }) => pack.digest));
}

export function createProposalGate(deps: LifecycleDeps, examined: Examined): ProposalGatePort {
  const { options, inventory } = deps;
  const outside = createOutside();
  /** Only one that was promoted. A model that was adopted has passed nothing, and one on trial is not tried on changes. */
  const promoted = async (): Promise<readonly ModelEntry[]> => ((await inventory.read()) ?? []).filter(({ stage, route, fingerprint }) => stage === 'promoted' && options.routes.some((own) => own.route === route && own.fingerprint === fingerprint));
  const passes = async (tenant: Tenant, entry: ModelEntry | undefined): Promise<boolean> => entry !== undefined && examined.covers(tenant, await packsPassed(deps, entry));
  /** The action is the one of the signed pack. What a tenant changed or added was in no examination. */
  const examinedAction = async (tenant: Tenant, action: ActionDef): Promise<boolean> => {
    const signed = await options.signedAction(tenant, action.id);
    return signed !== undefined && same(signed, action);
  };
  const of = (scope: TenantScope, tenant: Tenant): boolean => tenantIdOf(scope) === tenant.id;
  return Object.freeze({
    offers: (scope, tenant) => outside(async () => {
      if (!of(scope, tenant)) return false;
      for (const entry of await promoted()) if (await passes(tenant, entry)) return true;
      return false;
    }),
    passOf: (scope, tenant, modelRef, action) => outside(async () => {
      const entry = (await promoted()).find(({ route }) => route === modelRef);
      return entry && of(scope, tenant) && (await passes(tenant, entry)) && (await examinedAction(tenant, action)) ? entry.id : undefined;
    }),
    holds: (scope, tenant, pass, action) => outside(async () => of(scope, tenant) && (await passes(tenant, (await promoted()).find(({ id }) => id === pass))) && (await examinedAction(tenant, action))),
  } satisfies ProposalGatePort);
}
