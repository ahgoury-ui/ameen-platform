/** What is known of each model a deployment has or had, and of the one that is on its way into service. */
import type { ActorRef } from '@ameen/kernel';
import type { CanaryMeasure, RolloutSettings } from '@ameen/model-gateway';

/**
 * `adopted`: was in service when the inventory began, and has passed nothing. `registered`: named,
 * and asked by nobody. `checked`: passed offline. `rejected`: did not. `shadow`: answers beside the
 * model in service, for nobody. `canary`: serves a small share. `promoted`: serves. `rolled_back`:
 * was taken out again, by itself or by a person. `withdrawn`: given up before it met a customer.
 */
export type ModelStage = 'adopted' | 'registered' | 'checked' | 'rejected' | 'shadow' | 'canary' | 'promoted' | 'rolled_back' | 'withdrawn';

/** The model behind a route as it was when it was named. Another fingerprint is another model. */
export interface ModelIdentity {
  readonly route: string;
  readonly provider: string;
  readonly model: string;
  readonly fingerprint: string;
}

export interface ReportRef {
  readonly kind: 'offline' | 'shadow' | 'canary';
  readonly id: string;
  readonly passed: boolean;
}

export interface ModelEntry extends ModelIdentity {
  /** One way into service. The same model named again gets another. */
  readonly id: string;
  readonly stage: ModelStage;
  readonly since: string;
  readonly by: ActorRef;
  /** The model it is to take the place of, by its fingerprint. */
  readonly replaces?: string;
  /** What was found of it, in order. */
  readonly reports: readonly ReportRef[];
  /** The settings that held when its stage began. A change of the configuration does not move a rollout under way. */
  readonly settings?: RolloutSettings;
  readonly shadowAt?: number;
  readonly canaryAt?: number;
  readonly promotedAt?: number;
  /** Of one that was taken over unexamined and is gone: that it did serve. */
  readonly adopted?: true;
  /** Of a canary that was taken back: what was found, for as long as the ledger does not tell of it. */
  readonly untold?: readonly string[];
  /** Why it was rejected, rolled back or given up. */
  readonly reason?: string;
}

/** What became of the samples of one arm. `calls` count calls of the gateway, `turns` whole answers to a customer. */
export interface Tally {
  readonly calls: number;
  readonly failed: number;
  readonly slow: number;
  readonly latencyMs: number;
  /** Answers that said and decided nothing. */
  readonly empty: number;
  /** Of a shadow: calls that decided the same as the model in service. */
  readonly agreed: number;
  readonly turns: number;
  readonly unplaced: number;
  readonly ungrounded: number;
}
export type Tallies = Readonly<Record<'shadow' | 'canary' | 'control', Tally>>;
/** `all`: every sample. `even`: those of each tenant up to its part, so that none speaks for the others. */
export interface Counted {
  readonly all: Tallies;
  readonly even: Tallies;
}

export interface Regression {
  readonly measure: CanaryMeasure;
  readonly canary: string;
  readonly control: string;
}
