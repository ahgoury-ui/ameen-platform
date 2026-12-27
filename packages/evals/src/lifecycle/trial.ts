/**
 * A model on its way into service, as the gateway and the runtime meet it: which one serves a
 * conversation, what became of the samples, and the way back, which nobody has to ask for.
 */
import { ErrorCodes, bindTenantContext, isPlatformError, isoTimestamp, platformScope, type ActorRef, type JsonObject, type ModelSession, type Tenant, type TurnTrace } from '@ameen/kernel';
import type { CallNote, Rollout, RolloutSettings } from '@ameen/model-gateway';
import type { ModelLifecycleOptions } from './deps.js';
import { conflict, type Inventory } from './inventory.js';
import { sayRegression, worse, type Part, type Samples } from './measure.js';
import { Examined } from './examined.js';
import { REPORT_FORMAT, type ModelReport, type ReportShelf } from './report.js';
import type { ModelEntry, ModelIdentity, ReportRef } from './types.js';
import { armOf, decide } from './view.js';

export interface LifecycleDeps {
  readonly options: ModelLifecycleOptions;
  readonly inventory: Inventory;
  readonly samples: Samples;
  readonly shelf: ReportShelf;
}

export const identityOf = ({ route, provider, model, fingerprint }: ModelIdentity): ModelIdentity => ({ route, provider, model, fingerprint });
/** The last report of its offline run. */
export const offlineOf = ({ reports }: ModelEntry): ReportRef | undefined => reports.findLast(({ kind }) => kind === 'offline');
export const stamp = ({ options }: LifecycleDeps): string => isoTimestamp(options.clock);
const LIFECYCLE: ActorRef = Object.freeze({ kind: 'system', id: 'model-lifecycle' });

/** What every report says of the rollout it is about. */
export function reportOn(deps: LifecycleDeps, entry: ModelEntry, all: readonly ModelEntry[]): Pick<ModelReport, 'format' | 'id' | 'rollout' | 'model' | 'beside' | 'engine' | 'madeAt'> {
  const beside = all.find(({ fingerprint }) => fingerprint === entry.replaces);
  return { format: REPORT_FORMAT, id: deps.options.ids.next(), rollout: entry.id, model: identityOf(entry), ...(beside ? { beside: identityOf(beside) } : {}), engine: deps.options.engine, madeAt: stamp(deps) };
}

export async function record(deps: LifecycleDeps, type: string, actor: ActorRef, entry: ModelEntry, data: JsonObject): Promise<void> {
  const { id, route, model, fingerprint } = entry;
  await deps.options.ledger.appendPlatform(platformScope(), { type, actor, subject: `model:${id}`, data: { route, model, fingerprint, ...data }, occurredAt: stamp(deps) });
}

const underWay = (entries: readonly ModelEntry[]): ModelEntry | undefined => entries.find(({ stage }) => stage === 'shadow' || stage === 'canary');

export interface Trial extends Rollout {
  /** Counts what a turn became. Nobody waits for it, and it never throws. */
  noteTurn(tenant: Tenant, turn: { readonly session?: ModelSession; readonly trace: TurnTrace }): void;
  /** Takes a canary back when its samples say so. */
  judge(): Promise<void>;
  /** When everything noted so far is counted and judged. */
  settled(): Promise<void>;
}

type Outside = <T>(work: () => Promise<T>) => Promise<T>;
export const createOutside = (): Outside => bindTenantContext((work: () => Promise<unknown>) => work()) as Outside;

/** The report of a canary that was taken back, put to its entry afterwards. `undefined`: there is none, and that is told. */
async function reportAfter({ options, inventory, shelf }: LifecycleDeps, id: string, report: ModelReport): Promise<ReportRef | undefined> {
  let ref: ReportRef | undefined;
  try {
    const kept = (ref = await shelf.put(report));
    await inventory.change(id, ['rolled_back'], (now) => ({ ...now, reports: [...now.reports, kept] }));
    return kept;
  } catch (error) {
    options.onEvent?.({ type: 'failed', route: report.model.route, error });
    if (ref) await shelf.drop(ref.id).catch(() => undefined);
    return undefined;
  }
}

/** Takes a canary back when its samples say so. */
async function judge(deps: LifecycleDeps): Promise<void> {
  const { options, inventory, samples } = deps;
  const entries = await inventory.read();
  const entry = entries?.find(({ stage }) => stage === 'canary');
  if (!entries || !entry?.settings) return;
  const { all, even } = await samples.read(entry.id);
  const found = worse({ all, even }, entry.settings.canary);
  if (found.length === 0) return;
  const problems = found.map(sayRegression);
  const reason = `regression in ${found.map(({ measure }) => measure).join(', ')}`;
  // The way back is first and needs neither a key nor the ledger. What says why comes after it, and that it is missing is told.
  try {
    await inventory.change(entry.id, ['canary'], (now) => ({ ...now, stage: 'rolled_back', since: stamp(deps), by: LIFECYCLE, reason }));
  } catch (error) {
    // Another node was first, or a person was. One report of it is enough.
    if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return;
    throw error;
  }
  options.onEvent?.({ type: 'rolled_back', route: entry.route });
  const ref = await reportAfter(deps, entry.id, { ...reportOn(deps, entry, entries), kind: 'canary', passed: false, problems, samples: all, evenly: even, settings: entry.settings });
  await record(deps, 'models.rolled_back', LIFECYCLE, entry, { from: 'canary', to: 'rolled_back', report: ref?.id ?? null, problems });
}

/** Made outside every tenant's flow, and what it keeps is read and written there. */
export function createTrial(deps: LifecycleDeps): Trial {
  const { options, inventory, samples } = deps;
  const { crypto, scope } = options;
  const outside = createOutside();
  const routes = new Map(options.routes.map(({ route, fingerprint }) => [route, fingerprint]));
  const examined = new Examined(deps);
  const running = new Set<Promise<void>>();
  const later = (work: () => Promise<void>): void => {
    const run = outside(work).catch((error: unknown) => options.onEvent?.({ type: 'failed', error })).finally(() => void running.delete(run));
    running.add(run);
  };
  async function read(): Promise<{ readonly entries: readonly ModelEntry[]; readonly packs: ReadonlySet<string> }> {
    const entries = await inventory.read();
    if (!entries) throw conflict('there is no inventory yet');
    const trial = underWay(entries);
    return { entries, packs: trial ? await examined.packs(trial) : new Set() };
  }
  /** Whose sample it is, and how much of the least number it may give. */
  const partOf = (entry: ModelEntry, settings: RolloutSettings, tenant: string) => async (): Promise<Part> => ({
    tenant: Buffer.from(crypto.hash('sha-256', JSON.stringify([entry.id, tenant])).value, 'base64url').toString('hex').slice(0, 24),
    among: await examined.among(entry), least: entry.stage === 'shadow' ? settings.shadow.minSamples : settings.canary.minSamples,
  });
  return {
    async view(tenant, session) {
      const { entries, packs } = await outside(read);
      const { serving, entry, arm, route, beside } = decide(crypto, entries, { tenant: tenant.id, session, routes, covered: () => examined.covers(tenant, packs) });
      if (!entry?.settings || !arm || route === undefined || beside === undefined) return { serving };
      if (arm === 'shadow') return { serving, shadow: { rollout: entry.id, route, beside, account: scope, daily: entry.settings.shadow.daily } };
      return { serving, sample: { rollout: entry.id, arm, route: arm === 'canary' ? route : beside } };
    },
    judge: () => outside(() => judge(deps)),
    note: ({ rollout, arm, tenant, failed, latencyMs, empty, agreed }: CallNote) => later(async () => {
      const entry = (await inventory.read())?.find(({ id }) => id === rollout);
      if (!entry?.settings) return;
      await samples.add(rollout, arm, { calls: 1, failed: failed ? 1 : 0, slow: latencyMs > entry.settings.canary.slowMs ? 1 : 0, latencyMs: Math.round(latencyMs), empty: empty ? 1 : 0, agreed: agreed ? 1 : 0 }, partOf(entry, entry.settings, tenant));
      if (arm !== 'shadow') await judge(deps);
    }),
    noteTurn(tenant, { session, trace }) {
      // What rules alone answered says nothing about a model.
      if (!session || trace.modelCalls === 0) return;
      later(async () => {
        const { entries, packs } = await read();
        const entry = entries.find(({ stage }) => stage === 'canary');
        const arm = entry && examined.covers(tenant, packs) ? armOf(crypto, entry, tenant.id, session) : undefined;
        if (!entry?.settings || !arm) return;
        const unplaced = trace.routes.length > 0 && trace.routes.every(({ outcome }) => outcome === 'none');
        await samples.add(entry.id, arm, { turns: 1, unplaced: unplaced ? 1 : 0, ungrounded: trace.grounding === 'fallback' ? 1 : 0 }, partOf(entry, entry.settings, tenant.id));
        await judge(deps);
      });
    },
    async settled() {
      while (running.size > 0) await Promise.all(running);
    },
  };
}
