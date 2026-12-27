/**
 * The life of a model in this deployment: named, examined offline, asked in the shadow, tried on a
 * few, and then in service, or taken back. Each step needs what the step before it found, signed,
 * about exactly this model, these packs and this engine. Who may take a step is decided by whoever
 * calls; what a step needs is decided here, at the moment it is taken.
 */
import { ErrorCodes, PlatformError, type ProposalGatePort } from '@ameen/kernel';
import type { Rollout } from '@ameen/model-gateway';
import type { PackOutcome } from '../gate.js';
import { REASON_CHARS, type Examine, type ModelLifecycleOptions, type Step } from './deps.js';
import { Examined } from './examined.js';
import { tellLate } from './back.js';
import { begin } from './begin.js';
import { conflict, createInventory } from './inventory.js';
import { createSamples, notReady, shadowProblems } from './measure.js';
import { createEvidences, type Evidences } from './evidence.js';
import { createProposalGate } from './pass.js';
import { createReportShelf, type ReportShelf } from './report.js';
import { createOutside, createTrial, identityOf, loweredOf, offlineOf, record, reportOn, stamp, type LifecycleDeps, type Trial } from './trial.js';
import type { Counted, ModelEntry, ModelIdentity, ModelStage, ReportRef, Tallies } from './types.js';
import { IN_SERVICE } from './view.js';

export type NextStage = 'shadow' | 'canary' | 'promoted';

export interface ModelLifecycle {
  /** What the gateway asks. */
  readonly rollout: Rollout;
  readonly noteTurn: Trial['noteTurn'];
  /** What the runtime asks before a model may propose a change. */
  readonly proposals: ProposalGatePort;
  /** Begins the inventory when there is none, as `firstStart` says; takes a canary back that another process left to it, and writes into the ledger what one left out. */
  open(): Promise<void>;
  list(): Promise<readonly ModelEntry[]>;
  /** The routes of this node, and whether the model behind each is in service. */
  routes(): Promise<readonly (ModelIdentity & { readonly inService: boolean })[]>;
  tallies(id: string): Promise<Tallies>;
  report: ReportShelf['look'];
  /** What the reports of an entry show, for whoever looks into them. */
  readonly evidence: Evidences;
  /** Names a model that is to take the place of one in service. `replaces` is a route, and is left out only where none is in service. */
  register(route: string, replaces: string | undefined, step: Step): Promise<ModelEntry>;
  /** Examines it offline with the packs of this node, and signs what was found. */
  check(id: string, examine: Examine, step: Step): Promise<ModelEntry>;
  /** What the next stage still wants for. Empty when it can begin. */
  wanting(id: string, to: NextStage): Promise<readonly string[]>;
  /** The next stage. `report` is the offline report the decision was made on. */
  advance(id: string, to: NextStage, report: string, step: Step): Promise<ModelEntry>;
  /** Takes a model out, whatever its stage: back to the one that served before it. */
  takeBack(id: string, step: Step): Promise<ModelEntry>;
  settled(): Promise<void>;
}

const BEFORE: Readonly<Record<NextStage, ModelStage>> = { shadow: 'checked', canary: 'shadow', promoted: 'canary' };
const reasonOf = ({ reason }: Step): string => reason.slice(0, REASON_CHARS);
const inService = ({ stage }: ModelEntry): boolean => IN_SERVICE.includes(stage);
const missing = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'models: there is no such model');

class Lifecycle {
  readonly #deps: LifecycleDeps;
  readonly #examined: Examined;

  constructor(deps: LifecycleDeps, examined: Examined) {
    this.#deps = deps;
    this.#examined = examined;
  }

  async list(): Promise<readonly ModelEntry[]> {
    return (await this.#deps.inventory.read()) ?? [];
  }

  async routes(): ReturnType<ModelLifecycle['routes']> {
    const known = new Set((await this.list()).filter(inService).map(({ fingerprint }) => fingerprint));
    return this.#deps.options.routes.map((route) => ({ ...route, inService: known.has(route.fingerprint) }));
  }

  async open(): Promise<void> {
    await begin(this.#deps);
    for (const { route, inService: serves } of await this.routes()) if (!serves) this.#deps.options.onEvent?.({ type: 'not_in_service', route });
  }

  /** The models in service that this node can ask. */
  #serving(all: readonly ModelEntry[]): readonly ModelEntry[] {
    return all.filter((entry) => inService(entry) && this.#deps.options.routes.some(({ fingerprint }) => fingerprint === entry.fingerprint));
  }

  async #find(id: string): Promise<{ readonly entry: ModelEntry; readonly all: readonly ModelEntry[] }> {
    const all = await this.list();
    const entry = all.find((one) => one.id === id);
    if (!entry) throw missing();
    return { entry, all };
  }

  async register(route: string, replaces: string | undefined, step: Step): Promise<ModelEntry> {
    const { options, inventory } = this.#deps;
    const model = options.routes.find((one) => one.route === route);
    if (!model) throw missing();
    const make = (all: readonly ModelEntry[]): ModelEntry => {
      const serving = this.#serving(all);
      const old = serving.find((one) => one.route === replaces);
      if (replaces === undefined ? serving.length > 0 : !old) throw conflict('a new model takes the place of one that is in service here');
      if (all.some((one) => one.fingerprint === model.fingerprint && !['rejected', 'rolled_back', 'withdrawn'].includes(one.stage))) throw conflict('this model is in the inventory already');
      return { ...identityOf(model), id, stage: 'registered', since: stamp(this.#deps), by: step.by, reports: [], reason: reasonOf(step), ...(old ? { replaces: old.fingerprint } : {}) };
    };
    const id = options.ids.next();
    await record(this.#deps, 'models.registered', step.by, make(await this.list()), { to: 'registered', reason: reasonOf(step), ...(replaces === undefined ? {} : { replaces }) });
    return inventory.add(make);
  }

  async check(id: string, examine: Examine, step: Step): Promise<ModelEntry> {
    const { shelf, options } = this.#deps;
    const { entry, all } = await this.#find(id);
    const from: readonly ModelStage[] = ['registered', 'checked'];
    if (!from.includes(entry.stage)) throw conflict(`this model is ${entry.stage}`);
    this.#sameModel(entry);
    const old = this.#serving(all).find(({ fingerprint }) => fingerprint === entry.replaces);
    if (entry.replaces !== undefined && !old) throw conflict('the model it is to replace is no longer in service here');
    const packs = await examine(entry.route, old ? await examine(old.route, []) : []);
    const problems = [
      ...packs.flatMap(({ pack, problems: found }) => found.map((problem) => `${pack.id}: ${problem}`)),
      ...options.packs.filter(({ digest }) => !packs.some(({ pack }) => pack.digest === digest)).map(({ id: pack }) => `${pack}: was not run`),
      ...(options.packs.length === 0 ? ['there is no pack to examine it with'] : []),
    ];
    const passed = problems.length === 0 && packs.every((one) => one.passed);
    const ref = await shelf.put({ ...reportOn(this.#deps, entry, all), kind: 'offline', passed, problems, packs });
    const to = passed ? 'checked' : 'rejected';
    await record(this.#deps, 'models.checked', step.by, entry, { from: entry.stage, to, report: ref.id });
    return this.#move(entry, from, ref, (now) => ({ ...now, stage: to, reports: [...now.reports, ref], by: step.by, reason: passed ? reasonOf(step) : 'did not pass offline' }));
  }

  /** Moves an entry, and leaves no report behind that no entry names. */
  async #move(entry: ModelEntry, from: readonly ModelStage[], ref: ReportRef | undefined, change: (now: ModelEntry, all: readonly ModelEntry[]) => ModelEntry): Promise<ModelEntry> {
    try {
      return await this.#deps.inventory.change(entry.id, from, (now, all) => ({ ...change(now, all), since: stamp(this.#deps) }));
    } catch (error) {
      if (ref) await this.#deps.shelf.drop(ref.id);
      throw error;
    }
  }

  /** The route still leads to the model that was named. */
  #sameModel({ route, fingerprint }: ModelEntry): void {
    if (this.#deps.options.routes.find((one) => one.route === route)?.fingerprint !== fingerprint) throw conflict('the route no longer leads to the model that was named');
  }

  /** What its offline run is worth now: signed, passed, of this model on this way, with this engine and with every pack as it is loaded. */
  async #offline(entry: ModelEntry): Promise<readonly string[]> {
    const { shelf, options } = this.#deps;
    const ref = offlineOf(entry);
    if (!ref?.passed) return ['it has not passed offline'];
    const report = await shelf.sound(ref, { rollout: entry.id, fingerprint: entry.fingerprint });
    if (!report) return ['its offline report is not validly signed for it'];
    if (report.engine !== options.engine) return ['the engine changed since it was examined'];
    const passed = new Set(report.packs?.filter((one: PackOutcome) => one.passed).map(({ pack }) => pack.digest));
    return options.packs.filter(({ digest }) => !passed.has(digest)).map(({ id }) => `the pack ${id} is not the one it was examined with`);
  }

  async #wanting(entry: ModelEntry, all: readonly ModelEntry[], to: NextStage, counted: Counted): Promise<readonly string[]> {
    // Where nothing is in service there is nobody to compare with and nobody to take a share from.
    const alone = to === 'promoted' && entry.stage === 'checked' && entry.replaces === undefined;
    if (!alone && (entry.stage !== BEFORE[to] || entry.replaces === undefined)) return [`a model that is ${entry.stage} is not next to be ${to}`];
    const wanting = [...(await this.#offline(entry))];
    const serving = this.#serving(all);
    if (alone ? serving.length > 0 : !serving.some(({ fingerprint }) => fingerprint === entry.replaces)) wanting.push('what is in service changed since it was named');
    if (all.some(({ id, stage }) => id !== entry.id && (stage === 'shadow' || stage === 'canary'))) wanting.push('another model is on its way');
    if (alone || to === 'shadow') return wanting;
    if (!entry.settings) return ['it has no settings'];
    const among = await this.#examined.among(entry);
    return [...wanting, ...(to === 'canary' ? shadowProblems(counted, entry.settings, among) : notReady(counted, entry.settings.canary, among))];
  }

  async wanting(id: string, to: NextStage): Promise<readonly string[]> {
    const { entry, all } = await this.#find(id);
    return this.#wanting(entry, all, to, await this.#deps.samples.read(id));
  }

  async advance(id: string, to: NextStage, report: string, step: Step): Promise<ModelEntry> {
    const { options, samples, shelf } = this.#deps;
    const { entry, all } = await this.#find(id);
    this.#sameModel(entry);
    if (offlineOf(entry)?.id !== report) throw conflict('its offline report is not the one the decision was made on');
    const counted = await samples.read(id);
    const wanting = await this.#wanting(entry, all, to, counted);
    if (wanting.length > 0) throw conflict(wanting.join('; '));
    const sampled = entry.stage === 'shadow' || entry.stage === 'canary' ? entry.stage : undefined;
    const ref = sampled && (await shelf.put({ ...reportOn(this.#deps, entry, all), kind: sampled, passed: true, problems: [], samples: counted.all, evenly: counted.even, ...(entry.settings ? { settings: entry.settings } : {}) }));
    await record(this.#deps, 'models.advanced', step.by, entry, { from: entry.stage, to, report: ref?.id ?? report, reason: reasonOf(step), ...(sampled ? loweredOf(this.#deps, entry) : {}) });
    const at = options.clock.now();
    const began = to === 'shadow' ? { shadowAt: at, settings: options.settings } : to === 'canary' ? { canaryAt: at } : { promotedAt: at };
    return this.#move(entry, [entry.stage], ref, (now, others) => {
      if (offlineOf(now)?.id !== report || others.some(({ id: other, stage }) => other !== id && (stage === 'shadow' || stage === 'canary'))) throw conflict('the inventory changed meanwhile');
      if (entry.replaces !== undefined && !others.some((one) => inService(one) && one.fingerprint === entry.replaces)) throw conflict('the model it is to replace is no longer in service');
      return { ...now, ...began, stage: to, by: step.by, reason: reasonOf(step), reports: ref ? [...now.reports, ref] : now.reports };
    });
  }

  async takeBack(id: string, step: Step): Promise<ModelEntry> {
    const { entry, all } = await this.#find(id);
    const from: readonly ModelStage[] = ['adopted', 'registered', 'checked', 'shadow', 'canary', 'promoted'];
    const alone = (others: readonly ModelEntry[]): boolean => inService(entry) && !this.#serving(others).some((one) => one.id !== id);
    if (!from.includes(entry.stage)) throw conflict(`this model is ${entry.stage}`);
    if (alone(all)) throw conflict('no other model is in service here: to do without any, switch the platform to safe mode');
    const to = entry.stage === 'canary' || entry.stage === 'promoted' ? 'rolled_back' : 'withdrawn';
    await record(this.#deps, 'models.taken_back', step.by, entry, { from: entry.stage, to, reason: reasonOf(step) });
    return this.#move(entry, [entry.stage], undefined, (now, others) => {
      if (alone(others)) throw conflict('no other model is in service here');
      return { ...now, stage: to, by: step.by, reason: reasonOf(step), ...(now.stage === 'adopted' ? { adopted: true as const } : {}) };
    });
  }
}

/** Call it, and its methods that people start, outside every tenant's flow. */
export function createModelLifecycle(options: ModelLifecycleOptions): ModelLifecycle {
  const { storage: { documents, kv }, scope, signer, crypto } = options;
  const deps: LifecycleDeps = { options, inventory: createInventory(documents, scope), samples: createSamples(kv, scope), shelf: createReportShelf({ documents, scope, signer, crypto }) };
  const examined = new Examined(deps);
  const trial = createTrial(deps, examined);
  const steps = new Lifecycle(deps, examined);
  const outside = createOutside();
  return Object.freeze({
    rollout: Object.freeze({ view: trial.view, note: trial.note }),
    noteTurn: trial.noteTurn,
    proposals: createProposalGate(deps, examined),
    evidence: createEvidences(deps, examined),
    async open() {
      await outside(async () => {
        await steps.open();
        await tellLate(deps);
        trial.watch(await steps.list());
      });
      await trial.judge();
    },
    list: () => outside(() => steps.list()),
    routes: () => outside(() => steps.routes()),
    tallies: (id) => outside(() => deps.samples.read(id)).then(({ all }) => all),
    report: (id) => outside(() => deps.shelf.look(id)),
    register: (route, replaces, step) => outside(() => steps.register(route, replaces, step)),
    check: (id, examine, step) => outside(() => steps.check(id, examine, step)),
    wanting: (id, to) => outside(() => steps.wanting(id, to)),
    advance: (id, to, report, step) => outside(() => steps.advance(id, to, report, step)),
    takeBack: (id, step) => outside(() => steps.takeBack(id, step)),
    settled: trial.settled,
  } satisfies ModelLifecycle);
}
