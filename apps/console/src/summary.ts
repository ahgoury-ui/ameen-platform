/** What a draft would do, as the API sums it up for the two people who answer for it. */
import type { Json, Row } from './definition.js';
import type { Texted } from './connect.js';
import type { TextKey } from './texts/en.js';

export interface Departure {
  readonly code: string;
  readonly field?: string;
}
export interface Move {
  readonly text: string;
  readonly from: string | null;
  readonly to: string | null;
}
/** A rule that is added, or that becomes another one. */
export interface RuleChange {
  readonly rule: string;
  readonly action: string;
  readonly from: string | null;
  readonly to: string;
}
export interface SystemSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: 'rest' | 'mcp';
  readonly address: string;
  readonly region: string;
  readonly credential: string | null;
  readonly sentAs: string | null;
  readonly readOnly: boolean;
  readonly isNew: boolean;
  readonly changes: readonly { readonly what: 'name' | 'operation_added' | 'operation_changed'; readonly name?: string; readonly from?: Json; readonly to?: Json }[];
  readonly alsoSet?: Row;
}
export interface ActionSummary {
  readonly action: string;
  readonly operation: string;
  readonly title: Texted;
  readonly isNew: boolean;
  readonly does: 'read' | 'write';
  readonly riskTier: string;
  readonly confirmation: string;
  readonly calls: string;
  readonly agent: string;
  readonly phrases: readonly string[];
  readonly customerFrom: 'sign-in' | 'sign-in-and-asked' | 'asked' | 'nobody';
  readonly customerIn: readonly string[];
  readonly asksFor: readonly { readonly field: string; readonly name: string; readonly question: Texted; readonly values?: readonly string[]; readonly couldName?: 'person' | 'something' }[];
  readonly always: readonly { readonly field: string; readonly value: Json }[];
  readonly notSent: readonly string[];
  readonly shows: readonly { readonly from: string; readonly as: string; readonly masked: boolean; readonly personal: boolean }[];
  readonly notShown: readonly string[];
  readonly departures: readonly Departure[];
  readonly described: { readonly title: string; readonly description: string };
}
export interface Summary {
  readonly title: string;
  readonly preparedBy: string;
  readonly describedBy: string;
  readonly system: SystemSummary | null;
  readonly actions: readonly ActionSummary[];
  readonly assistant: {
    readonly brand: { readonly name: string; readonly color?: string } | null;
    readonly brandNow: { readonly name: string; readonly color?: string } | null;
    readonly notices: readonly { readonly locale: string; readonly text: string }[];
    /** Those of the name and the notices that speak of people. No judgement: where to look first. */
    readonly speaksOfPerson: readonly string[];
    readonly alwaysSaid: readonly { readonly locale: string; readonly text: string }[];
  };
  readonly rules: { readonly firstOfTenant: boolean; readonly kept: readonly string[]; readonly changes: readonly RuleChange[] };
  readonly moves: readonly Move[];
}

/** The summary of a request, or nothing where a newer or older server gives another one: then the parts themselves are shown. */
export function summaryOf(value: Json | undefined): Summary | undefined {
  const { actions, assistant, moves, rules } = (value ?? {}) as Row;
  return Array.isArray(actions) && Array.isArray(moves) && typeof assistant === 'object' && assistant !== null && typeof rules === 'object' && rules !== null ? (value as unknown as Summary) : undefined;
}

export const WHOSE: Readonly<Record<ActionSummary['customerFrom'], TextKey>> = { 'sign-in': 'c.whoseSignIn', 'sign-in-and-asked': 'c.whoseBoth', asked: 'c.whoseAsked', nobody: 'c.whoseNobody' };
export const PLACE_CHANGES: Readonly<Record<SystemSummary['changes'][number]['what'], TextKey>> = { name: 'c.changeName', operation_added: 'c.changeAdded', operation_changed: 'c.changeChanged' };
