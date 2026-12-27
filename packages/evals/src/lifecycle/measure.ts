/** What the samples say of a new model: counted in the store by all nodes together, and judged by named measures from a least number on. */
import type { KeyValueStore, TenantScope } from '@ameen/kernel';
import type { CanaryMeasure, RolloutSettings, SampleArm } from '@ameen/model-gateway';
import type { Regression, Tallies, Tally } from './types.js';

const SAMPLES = 'models.samples';
/** Longer than any rollout should take. The report keeps the sums for good. */
const KEPT_MS = 180 * 86_400_000;
const NAMES = ['calls', 'failed', 'slow', 'latencyMs', 'agreed', 'turns', 'unplaced', 'ungrounded'] as const satisfies readonly (keyof Tally)[];
const ARMS = ['shadow', 'canary', 'control'] as const;

export const nothingCounted = (): { -readonly [Name in keyof Tally]: number } => ({ calls: 0, failed: 0, slow: 0, latencyMs: 0, agreed: 0, turns: 0, unplaced: 0, ungrounded: 0 });

export interface Samples {
  /** Adds to the sums of an arm. How many there were is added first, so that no reader ever sees more bad ones than all. */
  add(rollout: string, arm: SampleArm, counts: Partial<Tally>): Promise<void>;
  read(rollout: string): Promise<Tallies>;
}

export function createSamples(kv: Pick<KeyValueStore, 'increment' | 'list'>, scope: TenantScope): Samples {
  return {
    async add(rollout, arm, counts) {
      for (const name of [...new Set<keyof Tally>(['calls', 'turns', ...NAMES])]) {
        const count = counts[name] ?? 0;
        if (count > 0) await kv.increment(scope, SAMPLES, `${rollout}.${arm}.${name}`, count, { ttlMs: KEPT_MS });
      }
    },
    async read(rollout) {
      const sums = { shadow: nothingCounted(), canary: nothingCounted(), control: nothingCounted() };
      const { items } = await kv.list(scope, SAMPLES, { prefix: `${rollout}.`, limit: 100 });
      for (const { key, value } of items) {
        const [arm, name] = key.slice(rollout.length + 1).split('.') as [(typeof ARMS)[number], (typeof NAMES)[number]];
        if (ARMS.includes(arm) && NAMES.includes(name) && typeof value === 'number') sums[arm][name] = value;
      }
      return sums;
    },
  };
}

const baseOf = (measure: CanaryMeasure): 'calls' | 'turns' => (measure === 'failed' || measure === 'slow' ? 'calls' : 'turns');
const text = (count: number, of: number): string => `${count} of ${of}`;

/**
 * What the model in service is taken to do while too few of its own samples are there. A call that
 * fails is rare for a model that serves. For the others nothing is known, and only what no model in
 * service would do counts against the new one.
 */
const UNKNOWN: Readonly<Record<CanaryMeasure, number>> = { failed: 0, slow: 0.5, unplaced: 0.5, ungrounded: 0.5 };

/** The measures by which the new model does worse than the one in service. Of fewer samples than the least, none. */
export function regressions({ canary, control }: Pick<Tallies, 'canary' | 'control'>, { minSamples, margins }: RolloutSettings['canary']): readonly Regression[] {
  return (Object.keys(margins) as CanaryMeasure[]).flatMap((measure) => {
    const base = baseOf(measure);
    if (canary[base] < minSamples) return [];
    const usual = control[base] < minSamples ? UNKNOWN[measure] : control[measure] / control[base];
    if (canary[measure] / canary[base] <= usual + margins[measure]) return [];
    return [{ measure, canary: text(canary[measure], canary[base]), control: text(control[measure], control[base]) }];
  });
}

/** Why a canary cannot be the model for everybody, or not yet. */
export function notReady(tallies: Tallies, settings: RolloutSettings['canary']): readonly string[] {
  const few = (['canary', 'control'] as const).flatMap((arm) => (tallies[arm].calls < settings.minSamples ? [`${tallies[arm].calls} calls of the ${arm} were counted, and ${settings.minSamples} are needed`] : []));
  return [...few, ...regressions(tallies, settings).map(sayRegression)];
}

export const sayRegression = ({ measure, canary, control }: Regression): string => `${measure}: ${canary} with the new model, ${control} with the one in service`;

/** Why a shadow is not followed by a canary, or not yet. */
export function shadowProblems({ shadow }: Pick<Tallies, 'shadow'>, { shadow: { minSamples }, canary: { margins } }: RolloutSettings): readonly string[] {
  if (shadow.calls < minSamples) return [`${shadow.calls} shadow calls were counted, and ${minSamples} are needed`];
  return shadow.failed / shadow.calls > margins.failed ? [`failed: ${text(shadow.failed, shadow.calls)}`] : [];
}
