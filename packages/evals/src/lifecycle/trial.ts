/**
 * A model on its way into service, as the gateway and the runtime meet it: which one serves a
 * conversation, what became of the samples, and the way back, which nobody has to ask for.
 */
import { bindTenantContext, isoTimestamp, platformScope, type ActorRef, type JsonObject, type ModelSession, type Tenant, type TurnTrace } from '@ameen/kernel';
import type { CallNote, Rollout, RolloutSettings } from '@ameen/model-gateway';
import type { ModelLifecycleOptions } from './deps.js';
import { conflict, type Inventory } from './inventory.js';
import { type Part, type Samples } from './measure.js';
import { judge } from './back.js';
import type { Examined } from './examined.js';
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

/** The number of tenants a trial needs samples of. It can be lowered while the trial is under way, which frees one that waits for tenants without traffic. A higher number holds from the next trial on. */
export const minTenantsOf = ({ options }: LifecycleDeps, { settings }: ModelEntry): number => Math.min(settings?.minTenants ?? 1, options.settings.minTenants);
/** Said of a trial that is judged by a lower number than it began with. */
export function loweredOf(deps: LifecycleDeps, entry: ModelEntry): { readonly lowered?: { readonly minTenants: number } } {
  const minTenants = minTenantsOf(deps, entry);
  return entry.settings && minTenants < entry.settings.minTenants ? { lowered: { minTenants } } : {};
}

/** What every report says of the rollout it is about. */
export function reportOn(deps: LifecycleDeps, entry: ModelEntry, all: readonly ModelEntry[]): Pick<ModelReport, 'format' | 'id' | 'rollout' | 'model' | 'beside' | 'engine' | 'madeAt' | 'lowered'> {
  const beside = all.find(({ fingerprint }) => fingerprint === entry.replaces);
  return { format: REPORT_FORMAT, id: deps.options.ids.next(), rollout: entry.id, model: identityOf(entry), ...(beside ? { beside: identityOf(beside) } : {}), engine: deps.options.engine, madeAt: stamp(deps), ...loweredOf(deps, entry) };
}

export async function record(deps: LifecycleDeps, type: string, actor: ActorRef, entry: ModelEntry, data: JsonObject): Promise<void> {
  const { id, route, model, fingerprint } = entry;
  await deps.options.ledger.appendPlatform(platformScope(), { type, actor, subject: `model:${id}`, data: { route, model, fingerprint, ...data }, occurredAt: stamp(deps) });
}

const PAGE = 1000;
/** Whether the platform's ledger holds a record of this kind. It reads all of it, so ask only where something is amiss. */
export async function ledgerTells({ options: { ledger } }: LifecycleDeps, wanted: (body: { readonly type?: unknown; readonly subject?: unknown }) => boolean): Promise<boolean> {
  for (let after = 0; ;) {
    const { records } = await ledger.read(platformScope(), { afterSequence: after, limit: PAGE });
    if (records.some(({ body }) => wanted(body))) return true;
    const last = records.at(-1);
    if (!last || records.length < PAGE) return false;
    after = last.sequence;
  }
}

const underWay = (entries: readonly ModelEntry[]): ModelEntry | undefined => entries.find(({ stage }) => stage === 'shadow' || stage === 'canary');

const DAY_MS = 86_400_000;
/** A trial that is in one stage for so long does not move by itself, or nobody looks at it. */
const STANDS_MS = 7 * DAY_MS;
/** Whether a trial stands still. While it does, no other model can be brought in. */
export const standsStill = ({ stage, since }: ModelEntry, now: number): boolean => (stage === 'shadow' || stage === 'canary') && now - Date.parse(since) >= STANDS_MS;

export interface Trial extends Rollout {
  /** Counts what a turn became. Nobody waits for it, and it never throws. */
  noteTurn(tenant: Tenant, turn: { readonly session?: ModelSession; readonly trace: TurnTrace }): void;
  /** Takes a canary back when its samples say so. */
  judge(): Promise<void>;
  /** Tells of a trial that stands still, once a day. */
  watch(entries: readonly ModelEntry[]): void;
  /** When everything noted so far is counted and judged. */
  settled(): Promise<void>;
}

type Outside = <T>(work: () => Promise<T>) => Promise<T>;
export const createOutside = (): Outside => bindTenantContext((work: () => Promise<unknown>) => work()) as Outside;

function createWatch(options: ModelLifecycleOptions): Trial['watch'] {
  let toldAt: { readonly entry: string; readonly at: number } | undefined;
  return (entries) => {
    const now = options.clock.now();
    const trial = underWay(entries);
    if (!trial || !standsStill(trial, now) || (toldAt?.entry === trial.id && now - toldAt.at < DAY_MS)) return;
    toldAt = { entry: trial.id, at: now };
    options.onEvent?.({ type: 'standing', route: trial.route });
  };
}

/** Made outside every tenant's flow, and what it keeps is read and written there. */
export function createTrial(deps: LifecycleDeps, examined: Examined): Trial {
  const { options, inventory, samples } = deps;
  const { crypto, scope } = options;
  const outside = createOutside();
  const routes = new Map(options.routes.map(({ route, fingerprint }) => [route, fingerprint]));
  const running = new Set<Promise<void>>();
  const later = (work: () => Promise<void>): void => {
    const run = outside(work).catch((error: unknown) => options.onEvent?.({ type: 'failed', error })).finally(() => void running.delete(run));
    running.add(run);
  };
  const watch = createWatch(options);
  async function read(): Promise<{ readonly entries: readonly ModelEntry[]; readonly packs: ReadonlySet<string> }> {
    const entries = await inventory.read();
    if (!entries) throw conflict('there is no inventory yet');
    const trial = underWay(entries);
    watch(entries);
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
    watch,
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
