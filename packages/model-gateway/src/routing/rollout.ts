/**
 * What the gateway asks while a new model is on its way into service: which routes serve a call
 * and in what order, whether the call is a sample, and whether it is also shown to a model that
 * serves nobody yet. Who decides that, and by which evidence, is not the gateway's business; it
 * only never serves with a route it was not told to, and tells what became of the samples.
 */
import type { ModelSession, Tenant, TenantScope } from '@ameen/kernel';
import type { Reader } from './reader.js';
import type { PeriodBudget } from './settings.js';

/** `canary`: served by the new model. `control`: as many others, served as before, to compare with. `shadow`: answered by the new model for nobody. */
export type SampleArm = 'canary' | 'control' | 'shadow';

export interface RolloutView {
  /** Of the routes a call could use, those that are in service, the first choice first. */
  serving(routes: readonly string[]): readonly string[];
  /** Set when what becomes of this call is counted: the route it is about. */
  readonly sample?: { readonly rollout: string; readonly arm: 'canary' | 'control'; readonly route: string };
  /** Set when the call is also shown to a route after its answer was given. `beside` is the route whose answers it is compared with. */
  readonly shadow?: { readonly rollout: string; readonly route: string; readonly beside: string; readonly account: TenantScope; readonly daily: PeriodBudget };
}

export interface CallNote {
  readonly rollout: string;
  readonly arm: SampleArm;
  /** Whose call it was, so that one tenant does not speak for all. */
  readonly tenant: string;
  /** The route gave no answer that can be used. */
  readonly failed: boolean;
  readonly latencyMs: number;
  /** It answered, and said and decided nothing: no text, no tool, no form filled in, or held back by its provider. */
  readonly empty?: boolean;
  /** Of a shadow: whether it decided the same. */
  readonly agreed?: boolean;
}

export interface Rollout {
  /** For one call. A rejection refuses the call: what may serve is not guessed. */
  view(tenant: Tenant, session: ModelSession | undefined): Promise<RolloutView>;
  /** Nobody waits for it, and it never throws. */
  note(note: CallNote): void;
}

/** How a new model is brought in. Set by the operator; a rollout under way keeps what held when its stage began. */
export interface RolloutSettings {
  /** A step nearer to the customers is taken on the samples of so many tenants at least, or of all where there are fewer. */
  readonly minTenants: number;
  readonly shadow: { readonly share: number; readonly minSamples: number; /** The least share of calls it must decide as the model in service does. */ readonly minAgreed: number; /** What all shadow calls of the deployment may use in a day. */ readonly daily: PeriodBudget };
  readonly canary: {
    readonly share: number;
    /** Nothing is concluded from fewer. */
    readonly minSamples: number;
    /** By how much each share of bad samples may be above that of the model it would replace. */
    readonly margins: Readonly<Record<CanaryMeasure, number>>;
    readonly slowMs: number;
  };
}

/**
 * `failed`: no answer that can be used. `slow`: later than `slowMs`. `empty`: an answer that
 * says and decides nothing. `unplaced`: a turn whose
 * requests went nowhere although the model was asked. `ungrounded`: a wording that failed the check against the results.
 */
export const CANARY_MEASURES = Object.freeze(['failed', 'slow', 'empty', 'unplaced', 'ungrounded'] as const);
export type CanaryMeasure = (typeof CANARY_MEASURES)[number];

export function readRollout(reader: Reader): RolloutSettings {
  reader.only('shadow', 'canary', 'minTenants');
  const shadow = reader.belowOrEmpty('shadow').only('share', 'minSamples', 'minAgreed', 'dailyTokens', 'dailyCost');
  const canary = reader.belowOrEmpty('canary').only('share', 'minSamples', 'margins', 'slowMs');
  const margins = canary.belowOrEmpty('margins').only(...CANARY_MEASURES);
  const cost = shadow.optionalText('dailyCost', /^\d{1,12}(\.\d{1,6})?$/, 'an amount as decimal text');
  return {
    minTenants: reader.integer('minTenants', 1, 100, 3),
    shadow: { share: shadow.number('share', 0.001, 1, 0.1), minSamples: shadow.integer('minSamples', 20, 1_000_000, 100), minAgreed: shadow.number('minAgreed', 0, 1, 0.7), daily: { tokens: shadow.integer('dailyTokens', 1, 1_000_000_000, 1_000_000), ...(cost === undefined ? {} : { cost }) } },
    canary: {
      // As many again are compared with, so that at most half can be served by the new model.
      share: canary.number('share', 0.001, 0.5, 0.05), minSamples: canary.integer('minSamples', 20, 1_000_000, 100), slowMs: canary.integer('slowMs', 1, 600_000, 8000),
      margins: { failed: margins.number('failed', 0, 0.5, 0.05), slow: margins.number('slow', 0, 0.5, 0.1), empty: margins.number('empty', 0, 0.5, 0.05), unplaced: margins.number('unplaced', 0, 0.5, 0.1), ungrounded: margins.number('ungrounded', 0, 0.5, 0.05) },
    },
  };
}
