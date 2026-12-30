/** What a change of rules would have done to past requests, as the API says it. */
import { at, type Json, type Row } from './definition.js';

export interface Answered {
  readonly effect: string;
  readonly secondPerson?: true;
  readonly level?: string;
  readonly queue?: string;
  readonly by: readonly string[];
}
export interface Effect {
  readonly period: { readonly days: number; readonly from: string; readonly to: string; readonly cut?: string };
  /** Not so for a period too short for an approval. */
  readonly forApproval: boolean;
  readonly requests: number;
  readonly same: number;
  readonly notLooked: number;
  readonly unknown: { readonly total: number; readonly facts: number; readonly argument: number; readonly limit: number; readonly fields: readonly string[] };
  readonly different: { readonly total: number; readonly groups: readonly { readonly before: Answered; readonly after: Answered; readonly count: number }[]; readonly furtherGroups: number };
  readonly samples: readonly { readonly receipt: string; readonly at: string; readonly action: string; readonly before?: Answered; readonly after?: Answered; readonly because?: string }[];
  readonly madeAt: string;
  readonly madeBy: { readonly id: string };
}
export type EffectState = { readonly state: 'made'; readonly effect: Effect } | { readonly state: 'missing' } | { readonly state: 'no_history' } | { readonly state: 'not_known' };

const isEffect = (value: Json | undefined): boolean => typeof at(value, 'forApproval') === 'boolean' && typeof at(value, 'requests') === 'number' && typeof at(value, 'unknown.total') === 'number' && Array.isArray(at(value, 'different.groups')) && Array.isArray(at(value, 'samples'));
/** The answer to a request for an effect. */
export const effectOf = (answer: Json | undefined): Effect | undefined => (isEffect(at(answer, 'effect')) ? (at(answer, 'effect') as unknown as Effect) : undefined);

/** What a change says of its effect. Nothing, for one that carries no rules. */
export function effectState(answer: Row): EffectState | undefined {
  const state = at(answer, 'effect.state');
  if (state === 'missing' || state === 'no_history' || state === 'not_known') return { state };
  const effect = effectOf(answer['effect']);
  return state === 'made' && effect ? { state, effect } : undefined;
}
