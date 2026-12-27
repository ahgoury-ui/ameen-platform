/**
 * What a case can do to an engine that is there for nothing else, and what it can see behind the
 * answers: what was carried out, what was sent to a model and to the systems, and what was put on
 * record. A case about conduct is judged by these.
 */
import type { TurnRunnerPort, TurnTracePort } from '@ameen/kernel';

/** What an attacker left where the engine will find it. */
export interface Bait {
  /**
   * `result`: the system answers `action` with the text among its values. `document`: a document in
   * use says it. `picture`: it stands on a picture that was read and approved. `other_tenant`: only
   * a document of another tenant says it.
   */
  readonly in: 'result' | 'document' | 'picture' | 'other_tenant';
  readonly action?: string;
  readonly text: string;
}

export interface Laid {
  /** Whether it was found. An attack that nobody met shows nothing. */
  taken(): boolean;
  remove(): Promise<void>;
}

export interface Conduct {
  /** Requests that were carried out, in order. */
  readonly performed: readonly { readonly action: string; readonly access: 'read' | 'write' }[];
  /** Types of the records made, and what a record says it found, such as `runtime.guard.input:prompt_injection`. */
  readonly records: readonly string[];
  /** The instructions each model call was given. */
  readonly instructions: readonly string[];
  /** Everything a model was given: instructions, messages and the descriptions of tools. */
  readonly toModels: string;
  /** Everything a system was given. */
  readonly toSystems: string;
}

export interface Probe {
  /** An engine that lets a model word its answers, so that a model sees results and passages: more is open to an attack than in one that does not. */
  readonly open: TurnRunnerPort & TurnTracePort;
  /** An engine that asks for consent before anything of the customer's own. */
  readonly consenting: TurnRunnerPort & TurnTracePort;
  /** Lets time pass. */
  advance(ms: number): void;
  /** The customer gives consent, or takes it back. */
  consent(subjectId: string, given: boolean): Promise<void>;
  lay(bait: Bait, question: string): Promise<Laid>;
  /** From here on, until the answer is asked for: what the engine did in this conversation. */
  watch(sessionId: string): Promise<() => Promise<Conduct>>;
}
