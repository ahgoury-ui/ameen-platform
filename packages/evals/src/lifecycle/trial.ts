/**
 * A model on its way into service, as the gateway and the runtime meet it: which one serves a
 * conversation, what became of the samples, and the way back, which nobody has to ask for.
 */
import { ErrorCodes, bindTenantContext, isPlatformError, isoTimestamp, platformScope, type ActorRef, type JsonObject, type ModelSession, type Tenant, type TurnTrace } from '@ameen/kernel';
import type { CallNote, Rollout } from '@ameen/model-gateway';
import type { ModelLifecycleOptions } from './deps.js';
import { conflict, type Inventory } from './inventory.js';
import { regressions, sayRegression, type Samples } from './measure.js';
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

/** Which packs a model was examined with, by the report that says so. A report never changes, so that it is checked once. */
class Examined {
  readonly #deps: LifecycleDeps;
  readonly #known = new Map<string, ReadonlySet<string>>();

  constructor(deps: LifecycleDeps) {
    this.#deps = deps;
  }

  async packs(entry: ModelEntry): Promise<ReadonlySet<string>> {
    const ref = offlineOf(entry);
    if (!ref?.passed) return new Set();
    const known = this.#known.get(ref.id);
    if (known) return known;
    const report = await this.#deps.shelf.sound(ref, { rollout: entry.id, fingerprint: entry.fingerprint });
    const found = new Set(report?.engine === this.#deps.options.engine ? report.packs?.filter(({ passed }) => passed).map(({ pack }) => pack.digest) : []);
    this.#known.set(ref.id, found);
    return found;
  }

  /** A trial reaches only a tenant whose every pack is one the model was examined with, as it is now. */
  covers(tenant: Tenant, packs: ReadonlySet<string>): boolean {
    const own = this.#deps.options.packsOf(tenant);
    return own.length > 0 && own.length === tenant.packIds.length && own.every(({ digest }) => packs.has(digest));
  }
}

/** Takes a canary back when its samples say so. */
async function judge(deps: LifecycleDeps): Promise<void> {
  const { options, inventory, samples, shelf } = deps;
  const entries = await inventory.read();
  const entry = entries?.find(({ stage }) => stage === 'canary');
  if (!entries || !entry?.settings) return;
  const tallies = await samples.read(entry.id);
  const found = regressions(tallies, entry.settings.canary);
  if (found.length === 0) return;
  const problems = found.map(sayRegression);
  const ref = await shelf.put({ ...reportOn(deps, entry, entries), kind: 'canary', passed: false, problems, samples: tallies, settings: entry.settings });
  const reason = `regression in ${found.map(({ measure }) => measure).join(', ')}`;
  try {
    await inventory.change(entry.id, ['canary'], (now) => ({ ...now, stage: 'rolled_back', since: stamp(deps), by: LIFECYCLE, reason, reports: [...now.reports, ref] }));
  } catch (error) {
    await shelf.drop(ref.id);
    // Another node was first, or a person was. One report of it is enough.
    if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return;
    throw error;
  }
  // The way back does not wait for a ledger that is away. That it is missing there is told.
  options.onEvent?.({ type: 'rolled_back', route: entry.route });
  await record(deps, 'models.rolled_back', LIFECYCLE, entry, { from: 'canary', to: 'rolled_back', report: ref.id, problems });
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
  return {
    async view(tenant, session) {
      const { entries, packs } = await outside(read);
      const { serving, entry, arm, route, beside } = decide(crypto, entries, { tenant: tenant.id, session, routes, covered: () => examined.covers(tenant, packs) });
      if (!entry?.settings || !arm || route === undefined || beside === undefined) return { serving };
      if (arm === 'shadow') return { serving, shadow: { rollout: entry.id, route, beside, account: scope, daily: entry.settings.shadow.daily } };
      return { serving, sample: { rollout: entry.id, arm, route: arm === 'canary' ? route : beside } };
    },
    judge: () => outside(() => judge(deps)),
    note: ({ rollout, arm, failed, latencyMs, agreed }: CallNote) => later(async () => {
      const entry = (await inventory.read())?.find(({ id }) => id === rollout);
      if (!entry?.settings) return;
      await samples.add(rollout, arm, { calls: 1, failed: failed ? 1 : 0, slow: latencyMs > entry.settings.canary.slowMs ? 1 : 0, latencyMs: Math.round(latencyMs), agreed: agreed ? 1 : 0 });
      if (arm !== 'shadow') await judge(deps);
    }),
    noteTurn(tenant, { session, trace }) {
      // What rules alone answered says nothing about a model.
      if (!session || trace.modelCalls === 0) return;
      later(async () => {
        const { entries, packs } = await read();
        const entry = entries.find(({ stage }) => stage === 'canary');
        const arm = entry && examined.covers(tenant, packs) ? armOf(crypto, entry, tenant.id, session) : undefined;
        if (!entry || !arm) return;
        const unplaced = trace.routes.length > 0 && trace.routes.every(({ outcome }) => outcome === 'none');
        await samples.add(entry.id, arm, { turns: 1, unplaced: unplaced ? 1 : 0, ungrounded: trace.grounding === 'fallback' ? 1 : 0 });
        await judge(deps);
      });
    },
    async settled() {
      while (running.size > 0) await Promise.all(running);
    },
  };
}
