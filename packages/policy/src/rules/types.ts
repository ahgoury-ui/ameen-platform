import type { AuthLevel, JsonPrimitive, LocalizedText, PolicyEffect } from '@ameen/kernel';

/** The whole operator set. There is no way to add one from a rule set. */
export const OPERATORS = Object.freeze([
  'eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'between', 'exists', 'starts_with', 'ends_with', 'contains', 'time_between',
] as const);
export type Operator = (typeof OPERATORS)[number];

export interface Comparison {
  readonly field: string;
  readonly op: Operator;
  readonly value: JsonPrimitive | readonly JsonPrimitive[];
}

export type Condition = { readonly all: readonly Condition[] } | { readonly any: readonly Condition[] } | { readonly not: Condition } | Comparison;

export interface RuleReason {
  readonly code: string;
  readonly message?: string;
}

export interface Rule {
  readonly id: string;
  readonly description?: string;
  readonly when: Condition;
  readonly effect: PolicyEffect;
  readonly reason?: RuleReason;
  /** With `confirm`. */
  readonly confirmation?: { readonly expiresInMs?: number; readonly dualControl?: boolean; readonly prompt?: LocalizedText };
  /** With `step_up`: the level the customer must reach. Default `step_up`. */
  readonly requiredAuthLevel?: AuthLevel;
  /** With `escalate`. */
  readonly queue?: string;
}

/** What a limit does when it is passed. A limit that cannot be evaluated always denies. */
export type LimitEffect = 'deny' | 'escalate';

interface LimitBase {
  readonly id: string;
  /** Action ids; a trailing `*` covers every id with that start, and `*` alone covers all. */
  readonly actions: readonly string[];
  /** When set, the quantity must be in this currency or unit; one in another, or in none, cannot be compared. */
  readonly currency?: string;
  readonly effect?: LimitEffect;
}

/** The most one request may carry. */
export interface CeilingLimit extends LimitBase {
  readonly kind: 'ceiling';
  readonly max: string;
}

/** The most requests, and optionally the highest total, inside a moving period. */
export interface VelocityLimit extends LimitBase {
  readonly kind: 'velocity';
  readonly per: 'customer' | 'session' | 'tenant';
  readonly windowSeconds: number;
  readonly maxCount: number;
  readonly maxTotal?: string;
}

export type Limit = CeilingLimit | VelocityLimit;

/** Where the quantity of a request is found. Default: the action's first slot of type `amount`. */
export interface QuantityBinding {
  readonly field: string;
  readonly currencyField?: string;
}

/** A rule set as its author writes it. Validated whole when it is stored and again when it is loaded. */
export interface RuleSet {
  readonly schema: 1;
  /** Chosen by the author; once stored under a tenant, a version never changes. */
  readonly version: string;
  readonly description?: string;
  /** IANA zone for every `time.*` field. Required when a rule uses one. */
  readonly timeZone?: string;
  /** When no rule matches. Default `deny`. */
  readonly defaultEffect?: 'deny' | 'escalate';
  readonly amount?: QuantityBinding;
  readonly rules: readonly Rule[];
  readonly limits?: readonly Limit[];
}

export interface RuleSetIssue {
  readonly path: string;
  readonly message: string;
}
