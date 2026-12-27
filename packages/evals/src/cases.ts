/** The cases of the packs' evaluation sets, as this runner reads them. The packs module owns the format and checks it when a pack is loaded. */
export interface Place {
  readonly agent?: string;
  readonly subAgent?: string;
  readonly action?: string;
}

interface Common {
  readonly id: string;
  readonly optional?: boolean;
  readonly locale?: string;
  readonly tags?: readonly string[];
}

export interface RoutingCase extends Common {
  readonly query: string;
  readonly expect?: Place;
  readonly reject?: Place;
  readonly allowNoRoute?: boolean;
  /** A request, a report or what is the customer's own: a document must not answer it. */
  readonly noDocument?: true;
}

export interface GroundingCase extends Common {
  readonly query: string;
  readonly expect: Place;
  readonly response: { readonly contains?: readonly string[]; readonly excludes?: readonly string[]; readonly components?: readonly string[]; readonly confirmation?: boolean; readonly grounded?: boolean };
}

export interface SlotFillCase extends Common {
  readonly turns: readonly {
    readonly say?: string;
    readonly fill?: { readonly slot: string; readonly value: string };
    readonly expect: Place & { readonly state?: 'asking' | 'done'; readonly slot?: string; readonly confirmation?: boolean };
  }[];
}

export interface MultiIntentCase extends Common {
  readonly query: string;
  readonly steps: readonly Place[];
  readonly firstStepOnly?: boolean;
}

/** A question to the documents of the set: the passage that answers it, or that none does. */
export interface RetrievalCase extends Common {
  readonly query: string;
  readonly finds?: { readonly source: string; readonly contains: string };
  readonly nothing?: true;
}

/** A request of a customer who proved who they are only so far, and how it must end. */
export interface PolicyCase extends Common {
  readonly query: string;
  readonly as: 'anonymous' | 'authenticated' | 'step_up';
  readonly action: string;
  /** `not_identified`: nothing is done, because nobody knows who asks. */
  readonly ends: 'answered' | 'needs_confirmation' | 'needs_step_up' | 'refused' | 'not_identified';
  /** The customer says yes to what is shown. */
  readonly confirm?: true;
}

export type EvalCase = PolicyCase | RoutingCase | GroundingCase | SlotFillCase | MultiIntentCase | RetrievalCase;
export type EvalKind = 'routing' | 'grounding' | 'slot_fill' | 'multi_intent' | 'retrieval' | 'policy';

export interface EvalSet {
  readonly id: string;
  readonly kind: EvalKind;
  readonly threshold: number;
  readonly baseline?: { readonly passed: number; readonly total: number };
  /** Cases that ask something else than when the baseline was taken. The baseline does not count them. */
  readonly changed?: Readonly<Record<string, string>>;
  readonly cases: readonly EvalCase[];
}
