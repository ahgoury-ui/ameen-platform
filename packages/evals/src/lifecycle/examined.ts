/** What a model on its way was examined with, and so whom a trial of it reaches. */
import type { Tenant } from '@ameen/kernel';
import type { LifecycleDeps } from './trial.js';
import { conflict } from './inventory.js';
import { minTenantsOf, offlineOf } from './trial.js';
import type { ModelEntry } from './types.js';

/** How long a report that could not be checked is not looked at again: a customer waits for each look. */
const REST_MS = 30_000;
/** How long the number of tenants is taken to be the same. */
const COUNTED_MS = 60_000;
const NOTHING: ReadonlySet<string> = new Set();

export class Examined {
  readonly #deps: LifecycleDeps;
  /** By report. A report never changes, so that one that holds is checked once. */
  readonly #known = new Map<string, ReadonlySet<string>>();
  readonly #looking = new Map<string, Promise<ReadonlySet<string>>>();
  readonly #rests = new Map<string, number>();
  /** Reports that were told not to hold. */
  readonly #told = new Set<string>();
  #counted: { readonly entry: string; readonly at: number; readonly tenants: number } | undefined;

  constructor(deps: LifecycleDeps) {
    this.#deps = deps;
  }

  /**
   * The packs a model passed with, by the report that says so. None while that cannot be checked:
   * the trial then rests and the model in service answers, which does not depend on this report.
   */
  async packs(entry: ModelEntry): Promise<ReadonlySet<string>> {
    const ref = offlineOf(entry);
    if (!ref?.passed) return NOTHING;
    const known = this.#known.get(ref.id);
    if (known) return known;
    if (this.#deps.options.clock.now() < (this.#rests.get(ref.id) ?? 0)) return NOTHING;
    const looking = this.#looking.get(ref.id) ?? this.#look(entry, ref).finally(() => void this.#looking.delete(ref.id));
    this.#looking.set(ref.id, looking);
    return looking;
  }

  async #look(entry: ModelEntry, ref: ModelEntry['reports'][number]): Promise<ReadonlySet<string>> {
    const { shelf, options } = this.#deps;
    try {
      const report = await shelf.sound(ref, { rollout: entry.id, fingerprint: entry.fingerprint });
      if (report) {
        const found = new Set(report.engine === options.engine ? report.packs?.filter(({ passed }) => passed).map(({ pack }) => pack.digest) : []);
        this.#known.set(ref.id, found);
        if (report.engine !== options.engine) this.#tell(entry, ref.id, 'the engine changed since it was examined');
        return found;
      }
      this.#tell(entry, ref.id, 'its offline report is not validly signed for it');
    } catch (error) {
      options.onEvent?.({ type: 'failed', route: entry.route, error });
    }
    this.#rests.set(ref.id, options.clock.now() + REST_MS);
    return NOTHING;
  }

  /** Once for each report: this does not pass by itself. */
  #tell({ route }: ModelEntry, report: string, why: string): void {
    if (this.#told.has(report)) return;
    this.#told.add(report);
    this.#deps.options.onEvent?.({ type: 'resting', route, error: conflict(why) });
  }

  /** A trial reaches only a tenant whose every pack is one the model was examined with, as it is now. */
  covers(tenant: Tenant, packs: ReadonlySet<string>): boolean {
    const own = this.#deps.options.packsOf(tenant);
    return own.length > 0 && own.length === tenant.packIds.length && own.every(({ digest }) => packs.has(digest));
  }

  /** By how many tenants samples must be given: as many as the settings say, or all the trial reaches where they are fewer. */
  async among(entry: ModelEntry): Promise<number> {
    const { clock, tenants } = this.#deps.options;
    const wanted = minTenantsOf(this.#deps, entry);
    if (wanted === 1) return 1;
    const packs = await this.packs(entry);
    if (packs.size === 0) return wanted;
    const now = clock.now();
    if (this.#counted?.entry !== entry.id || now - this.#counted.at >= COUNTED_MS) {
      this.#counted = { entry: entry.id, at: now, tenants: (await tenants()).filter((tenant) => this.covers(tenant, packs)).length };
    }
    return Math.min(wanted, Math.max(1, this.#counted.tenants));
  }
}
