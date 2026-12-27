/** What the samples say of a new model: counted in the store by all nodes together, and judged by named measures from a least number on. */
import type { KeyValueStore, TenantScope } from '@ameen/kernel';
import type { CanaryMeasure, RolloutSettings, SampleArm } from '@ameen/model-gateway';
import type { Counted, Regression, Tallies, Tally } from './types.js';

const SAMPLES = 'models.samples';
/** How much of the even sums each tenant gave. */
const PARTS = 'models.samples.parts';
/** Longer than any rollout should take. The report keeps the sums for good. */
const KEPT_MS = 180 * 86_400_000;
const NAMES = ['calls', 'failed', 'slow', 'latencyMs', 'empty', 'agreed', 'turns', 'unplaced', 'ungrounded'] as const satisfies readonly (keyof Tally)[];
const ARMS = ['shadow', 'canary', 'control'] as const;

export const nothingCounted = (): { -readonly [Name in keyof Tally]: number } => ({ calls: 0, failed: 0, slow: 0, latencyMs: 0, empty: 0, agreed: 0, turns: 0, unplaced: 0, ungrounded: 0 });

/** Whose sample it is, under a name that says nothing, and by how many tenants the least number must be given. */
export interface Part {
  readonly tenant: string;
  readonly among: number;
  readonly least: number;
}

/** What one tenant may give towards the least number. */
export const partOf = ({ among, least }: Pick<Part, 'among' | 'least'>): number => (among <= 1 ? Infinity : Math.ceil(least / among));

const noTallies = () => ({ shadow: nothingCounted(), canary: nothingCounted(), control: nothingCounted() });

export interface Samples {
  /** Adds to the sums of an arm. How many there were is added first, so that no reader ever sees more bad ones than all. */
  add(rollout: string, arm: SampleArm, counts: Partial<Tally>, part: () => Promise<Part>): Promise<void>;
  read(rollout: string): Promise<Counted>;
}

export function createSamples(kv: Pick<KeyValueStore, 'get' | 'increment' | 'list'>, scope: TenantScope): Samples {
  const kept = { ttlMs: KEPT_MS };
  const count = async (kind: keyof Counted, rollout: string, arm: SampleArm, counts: Partial<Tally>): Promise<void> => {
    for (const name of [...new Set<keyof Tally>(['calls', 'turns', ...NAMES])]) if ((counts[name] ?? 0) > 0) await kv.increment(scope, SAMPLES, `${rollout}.${kind}.${arm}.${name}`, counts[name] ?? 0, kept);
  };
  const numberAt = async (namespace: string, key: string): Promise<number> => Number((await kv.get(scope, namespace, key))?.value ?? 0);
  return {
    async add(rollout, arm, counts, part) {
      await count('all', rollout, arm, counts);
      const { tenant, among, least } = await part();
      const base = counts.calls ? 'calls' : 'turns';
      const own = `${rollout}.${arm}.${base}.${tenant}`;
      // It grows with what the others give, so that a trial that goes on for long goes on being counted.
      const most = Math.max(partOf({ among, least }), Math.ceil((await numberAt(SAMPLES, `${rollout}.even.${arm}.${base}`)) / among));
      if ((await numberAt(PARTS, own)) >= most) return;
      await kv.increment(scope, PARTS, own, 1, kept);
      await count('even', rollout, arm, counts);
    },
    async read(rollout) {
      const sums = { all: noTallies(), even: noTallies() };
      const { items } = await kv.list(scope, SAMPLES, { prefix: `${rollout}.`, limit: 100 });
      for (const { key, value } of items) {
        const [kind, arm, name] = key.slice(rollout.length + 1).split('.') as [keyof Counted, (typeof ARMS)[number], (typeof NAMES)[number]];
        if (Object.hasOwn(sums, kind) && ARMS.includes(arm) && NAMES.includes(name) && typeof value === 'number') sums[kind][arm][name] = value;
      }
      return sums;
    },
  };
}

const baseOf = (measure: CanaryMeasure): 'calls' | 'turns' => (measure === 'unplaced' || measure === 'ungrounded' ? 'turns' : 'calls');
const text = (count: number, of: number): string => `${count} of ${of}`;

/**
 * What the model in service is taken to do while too few of its own samples are there. A call that
 * fails is rare for a model that serves. For the others nothing is known, and only what no model in
 * service would do counts against the new one.
 */
const UNKNOWN: Readonly<Record<CanaryMeasure, number>> = { failed: 0, slow: 0.5, empty: 0, unplaced: 0.5, ungrounded: 0.5 };

/**
 * What sends a canary back: worse in all samples, or in those that count evenly. One tenant for
 * whom it does worse is enough. It must not wait for others who may not come.
 */
export function worse({ all, even }: Counted, settings: RolloutSettings['canary']): readonly Regression[] {
  const found = regressions(all, settings);
  return [...found, ...regressions(even, settings).filter(({ measure }) => !found.some((one) => one.measure === measure))];
}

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

const evenly = (among: number, least: number): string => (among <= 1 ? '' : `; no tenant for more than ${partOf({ among, least })} of them`);

/** Why a canary cannot be the model for everybody, or not yet. */
export function notReady(counted: Counted, settings: RolloutSettings['canary'], among: number): readonly string[] {
  const few = (['canary', 'control'] as const).flatMap((arm) => (['calls', 'turns'] as const).flatMap((base) => (counted.even[arm][base] < settings.minSamples ? [`${counted.even[arm][base]} ${base} of the ${arm} were counted, and ${settings.minSamples} are needed${evenly(among, settings.minSamples)}`] : [])));
  return [...few, ...worse(counted, settings).map(sayRegression)];
}

export const sayRegression = ({ measure, canary, control }: Regression): string => `${measure}: ${canary} with the new model, ${control} with the one in service`;

/** Why a shadow is not followed by a canary, or not yet. */
export function shadowProblems({ even: { shadow } }: Counted, { shadow: { minSamples, minAgreed }, canary: { margins } }: RolloutSettings, among: number): readonly string[] {
  if (shadow.calls < minSamples) return [`${shadow.calls} shadow calls were counted, and ${minSamples} are needed${evenly(among, minSamples)}`];
  return [
    ...(['failed', 'empty'] as const).flatMap((measure) => (shadow[measure] / shadow.calls > margins[measure] ? [`${measure}: ${text(shadow[measure], shadow.calls)}`] : [])),
    ...(shadow.agreed / shadow.calls < minAgreed ? [`agreed: ${text(shadow.agreed, shadow.calls)} decided as the model in service did, and ${minAgreed} of them must`] : []),
  ];
}
