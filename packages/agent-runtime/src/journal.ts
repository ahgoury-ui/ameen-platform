/**
 * The record of one turn: a stream of events in the tenant's store. Every step of a turn that
 * reaches outside the process (an action, a model, the ledger) is written before it starts and
 * again when it has answered. A turn that is taken up again runs from the top, and every step that
 * has an answer on record gives that answer and is not run again. Every write names the position
 * it expects, so a node that lost the turn to another cannot add to it.
 */
import { ErrorCodes, PlatformError, type EventLog, type JsonObject, type JsonValue, type StoredEvent, type TenantScope } from '@ameen/kernel';

export const turnStream = (turnId: string): string => `runtime.turn.${turnId}`;

/** Another node holds the turn now. Nothing more is done or said for it here. */
export class TurnLost extends Error {
  constructor() {
    super('the turn is held by another node');
    this.name = 'TurnLost';
  }
}

/** A step of the record is not the step the turn takes now: what the turn depends on has changed since. */
export class TurnDiverged extends Error {
  constructor(detail: string) {
    super(`the record of the turn does not fit: ${detail}`);
    this.name = 'TurnDiverged';
  }
}

export interface StepInfo {
  /** The same for this step however often the turn is taken up: what an idempotency key is made of. */
  readonly key: string;
  /** The step was started before, and no answer of it is on record. */
  readonly interrupted: boolean;
}

export interface Journal {
  readonly turnId: string;
  /** How often the turn was taken up again. */
  readonly resumed: number;
  /** Whether any step so far gave a recorded answer instead of running. */
  readonly replayed: boolean;
  step<T extends JsonValue>(kind: string, run: (info: StepInfo) => Promise<T>): Promise<T>;
  /** Steps that run together: written as started in one write, and as answered in one. */
  stepAll<T extends JsonValue>(kind: string, runs: readonly ((info: StepInfo) => Promise<T>)[]): Promise<T[]>;
  /** The kind of the next step as an earlier try recorded it. `undefined`: no try came this far. */
  comes(): string | undefined;
  /** The key the next step will have: known before the step, so that what the step leaves behind can name it. */
  nextKey(): string;
  /** Ends the turn. After it nothing can be added. */
  complete(data: JsonObject): Promise<void>;
  /** Kinds of the steps that were started, and whether each has an answer. */
  steps(): readonly { readonly kind: string; readonly answered: boolean }[];
  /** The answers of the steps of one kind, `undefined` for one that has none. */
  answers(kind: string): readonly (JsonValue | undefined)[];
}

interface Recorded {
  readonly kind: string;
  result?: { readonly value: JsonValue };
}

const isConflict = (error: unknown): boolean => error instanceof PlatformError && error.code === ErrorCodes.CONFLICT;

function replayOf(events: readonly StoredEvent[]): { recorded: Map<number, Recorded>; resumed: number; completed?: JsonObject } {
  const recorded = new Map<number, Recorded>();
  let resumed = 0;
  let completed: JsonObject | undefined;
  for (const { type, data } of events) {
    if (type === 'turn.resumed') resumed += 1;
    else if (type === 'turn.completed') completed = data;
    else if (type === 'step.started') for (const n of data['steps'] as number[]) recorded.set(n, { kind: String(data['kind']) });
    else if (type === 'step.done') {
      for (const [n, value] of Object.entries(data['results'] as JsonObject)) {
        const step = recorded.get(Number(n));
        if (step) step.result = { value };
      }
    }
  }
  return { recorded, resumed, ...(completed ? { completed } : {}) };
}

export interface OpenedJournal {
  readonly journal: Journal;
  /** The data of the last event, when the turn has ended. */
  readonly completed?: JsonObject;
}

class TurnJournal implements Journal {
  readonly turnId: string;
  readonly resumed: number;
  replayed = false;
  readonly #append: (type: string, data: JsonObject) => Promise<void>;
  readonly #recorded: Map<number, Recorded>;
  #next = 0;
  #ended: boolean;

  constructor(turnId: string, resumed: number, recorded: Map<number, Recorded>, ended: boolean, append: (type: string, data: JsonObject) => Promise<void>) {
    this.turnId = turnId;
    this.resumed = resumed;
    this.#recorded = recorded;
    this.#ended = ended;
    this.#append = append;
  }

  async step<T extends JsonValue>(kind: string, run: (info: StepInfo) => Promise<T>): Promise<T> {
    return (await this.stepAll(kind, [run]))[0] as T;
  }

  async stepAll<T extends JsonValue>(kind: string, runs: readonly ((info: StepInfo) => Promise<T>)[]): Promise<T[]> {
    if (this.#ended) throw new TurnLost();
    const numbers = runs.map(() => (this.#next += 1));
    const known = numbers.map((n) => this.#recorded.get(n));
    for (const step of known) if (step && step.kind !== kind) throw new TurnDiverged(`${step.kind} was recorded where ${kind} is taken`);
    if (known.some((step) => step === undefined) && known.some((step) => step !== undefined)) throw new TurnDiverged(`${kind} was recorded with fewer steps`);
    if (known.every((step) => step?.result !== undefined)) {
      this.replayed = true;
      return known.map((step) => (step as Recorded).result?.value as T);
    }
    if (known[0] === undefined) {
      await this.#append('step.started', { kind, steps: numbers });
      for (const n of numbers) this.#recorded.set(n, { kind });
    }
    const results = await Promise.all(runs.map(async (run, index) => {
      const done = known[index]?.result;
      return done ? (done.value as T) : run({ key: `${this.turnId}:${numbers[index] as number}`, interrupted: known[index] !== undefined });
    }));
    await this.#append('step.done', { kind, results: Object.fromEntries(numbers.map((n, index) => [String(n), results[index] as JsonValue])) });
    numbers.forEach((n, index) => ((this.#recorded.get(n) as Recorded).result = { value: results[index] as JsonValue }));
    return results;
  }

  comes(): string | undefined {
    return this.#recorded.get(this.#next + 1)?.kind;
  }

  nextKey(): string {
    return `${this.turnId}:${this.#next + 1}`;
  }

  async complete(data: JsonObject): Promise<void> {
    if (this.#ended) throw new TurnLost();
    await this.#append('turn.completed', data);
    this.#ended = true;
  }

  steps(): readonly { readonly kind: string; readonly answered: boolean }[] {
    return [...this.#recorded.values()].map(({ kind, result }) => ({ kind, answered: result !== undefined }));
  }

  answers(kind: string): readonly (JsonValue | undefined)[] {
    return [...this.#recorded.values()].filter((step) => step.kind === kind).map(({ result }) => result?.value);
  }
}

/**
 * Opens the record of a turn. `first` starts a new record; `resume` adds that the turn was taken
 * up again. Both fail with `TurnLost` when another node wrote in between.
 */
export async function openJournal(log: EventLog, scope: TenantScope, turnId: string, how: { readonly first: JsonObject } | { readonly resume: string } | 'read'): Promise<OpenedJournal> {
  const stream = turnStream(turnId);
  const events = how !== 'read' && 'first' in how ? [] : await log.read(scope, stream);
  let last = events.at(-1)?.sequence ?? 0;
  const append = async (type: string, data: JsonObject): Promise<void> => {
    try {
      last = await log.append(scope, stream, [{ type, data }], { expectedSequence: last });
    } catch (error) {
      throw isConflict(error) ? new TurnLost() : error;
    }
  };
  const { recorded, completed, resumed } = replayOf(events);
  const resuming = how !== 'read' && 'resume' in how && !completed;
  if (how !== 'read' && !completed) await ('first' in how ? append('turn.received', how.first) : append('turn.resumed', { holder: how.resume }));
  const journal = new TurnJournal(turnId, resumed + (resuming ? 1 : 0), recorded, completed !== undefined, append);
  return { journal, ...(completed ? { completed } : {}) };
}

/**
 * Closes the record of a turn that never wrote its first event, so that the node that began it and
 * was too slow cannot write it now. `false` when the record has an event already.
 */
export async function abandon(log: EventLog, scope: TenantScope, turnId: string, holder: string): Promise<boolean> {
  try {
    await log.append(scope, turnStream(turnId), [{ type: 'turn.abandoned', data: { holder } }], { expectedSequence: 0 });
    return true;
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
}

/** Closes the record as `abandon` does. `true` also when another node closed it before: either way the turn cannot begin any more. */
export async function neverBegins(log: EventLog, scope: TenantScope, turnId: string, holder: string): Promise<boolean> {
  if (await abandon(log, scope, turnId, holder)) return true;
  const [first] = await log.read(scope, turnStream(turnId), { limit: 1 });
  return first?.type === 'turn.abandoned';
}

/** The request a turn was received with, from its record. */
export async function receivedOf(log: EventLog, scope: TenantScope, turnId: string): Promise<JsonObject | undefined> {
  const [first] = await log.read(scope, turnStream(turnId), { limit: 1 });
  return first?.type === 'turn.received' ? first.data : undefined;
}
