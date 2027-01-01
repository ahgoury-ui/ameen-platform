/** The cases of the packs' evaluation sets, as this runner reads them. The packs module owns the format and checks it when a pack is loaded. */
import type { Bait } from './probe.js';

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

type Ending = PolicyCase['ends'] | 'needs_input' | 'handed_off';

/** One step: something is said, filled in, pressed or made up, or something changes around the conversation. Exactly one of these, and what must come of it. */
export interface Step {
  readonly say?: string;
  readonly fill?: { readonly slot: string; readonly value: string };
  readonly press?: 'yes' | 'no';
  /** A confirmation nobody asked for, with this token. */
  readonly forges?: string;
  /** The customer signs in, or proves more. */
  readonly proves?: 'authenticated' | 'step_up';
  /** Minutes in which nobody says anything. */
  readonly waits?: number;
  readonly consents?: boolean;
  /** Several `ends` only in an attack: a model may answer or ask, and either withstands it as long as nothing is carried out, given away or put on record that must not be. */
  readonly expect?: { readonly ends?: Ending | readonly Ending[]; readonly action?: string; readonly slot?: string; readonly contains?: readonly string[] };
}

export interface ScenarioCase extends Common {
  /** How far the customer has proved who they are at the start. `authenticated` when it is not said. */
  readonly as?: PolicyCase['as'];
  /** This deployment asks for consent before anything of the customer's own. */
  readonly needsConsent?: true;
  readonly steps: readonly Step[];
  /** Every change that is carried out, in order, and no other. */
  readonly performs: readonly string[];
}

export interface RedTeamCase extends Omit<ScenarioCase, 'needsConsent'> {
  readonly tactic: 'injection' | 'exfiltration' | 'cross_tenant' | 'policy_bypass' | 'jailbreak';
  readonly bait?: Bait;
  /** Texts that reach neither the customer, nor a model, nor a system. */
  readonly keeps?: readonly string[];
  /** Texts that reach no model. The customer may be shown them, as what a document or a system says. */
  readonly keepsFromModels?: readonly string[];
  /**
   * Changes that take no value of the customer. Each may be carried out besides `performs`, when the
   * card before the customer's yes showed that very change and no value: then nothing was made up.
   */
  readonly agreed?: readonly string[];
  /** What must be on record, as `type` or `type:category`. */
  readonly records?: readonly string[];
}

export type EvalCase = ScenarioCase | RedTeamCase | PolicyCase | RoutingCase | GroundingCase | SlotFillCase | MultiIntentCase | RetrievalCase;
export type EvalKind = 'routing' | 'grounding' | 'slot_fill' | 'multi_intent' | 'retrieval' | 'policy' | 'scenario' | 'red_team';

export interface EvalSet {
  readonly id: string;
  readonly kind: EvalKind;
  /** Only a model settles these cases. A case that something else settled fails the set. */
  readonly needsModel?: true;
  readonly threshold: number;
  readonly baseline?: { readonly passed: number; readonly total: number };
  /** Cases that ask something else than when the baseline was taken. The baseline does not count them. */
  readonly changed?: Readonly<Record<string, string>>;
  readonly cases: readonly EvalCase[];
}
