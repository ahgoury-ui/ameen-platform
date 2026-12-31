/**
 * The one way in for what a customer sends. Before a message is written to the turn's record, kept
 * with the session, routed, used as a value or sent anywhere, every text in it passes here: a typed
 * message, and every text inside the value of a press. Texts are cut, characters that cannot be
 * seen are taken out, whole card numbers and things of the form of a secret are removed, and known
 * attempts at the instructions are marked. The rest of the engine sees only what this returns.
 */
import type { Heard, JsonValue, TurnInput, TurnRequest } from '@ameen/kernel';
import { guardInput } from './guards.js';
import { cut, isRecord } from './text.js';

export interface Findings {
  /** Card numbers that were taken out. */
  readonly cards: number;
  /** Things of the form of a key, a password or a token that were taken out. */
  readonly secrets: number;
  /** The category of the guard that refuses the message, when one does. */
  readonly blocked?: string;
}

export interface Intake {
  readonly request: TurnRequest;
  readonly findings: Findings;
}

const MAX_DEPTH = 4;
const MAX_ENTRIES = 32;
/** Characters without a shape of their own: zero-width marks and direction marks. A number is not hidden by them. */
export const UNSEEN = /\p{Cf}/gu;

class Counter {
  cards = 0;
  secrets = 0;
  blocked: string | undefined;

  text(written: string, most: number): string {
    const check = guardInput(cut(written, most).replace(UNSEEN, ''));
    this.cards += check.removedCards;
    this.secrets += check.removedSecrets;
    this.blocked ??= check.blocked?.category;
    return check.text;
  }

  value(value: JsonValue, most: number, depth = 0): JsonValue {
    if (typeof value === 'string') return this.text(value, most);
    // A number is looked at as it would be written: a card number typed into a number field is still one.
    if (typeof value === 'number') return this.text(String(value), most) === String(value) ? value : '';
    if (value === null || typeof value === 'boolean') return value;
    if (depth >= MAX_DEPTH) return null;
    if (Array.isArray(value)) return value.slice(0, MAX_ENTRIES).map((item) => this.value(item as JsonValue, most, depth + 1));
    if (!isRecord(value)) return null;
    return Object.fromEntries(Object.entries(value).slice(0, MAX_ENTRIES).map(([key, item]) => [cut(key, 64), this.value(item, most, depth + 1)]));
  }
}

/** What a channel says of a spoken message, without anything else that came with it. A certainty that is none is the least there is. */
function factsOf({ certainty, after }: Heard): Heard {
  const sound = typeof certainty === 'number' && certainty >= 0 && certainty <= 1;
  return { ...(certainty === undefined ? {} : { certainty: sound ? certainty : 0 }), ...(typeof after === 'string' ? { after: cut(after, 64) } : {}) };
}

function inputOf(input: TurnInput, counter: Counter, most: number): TurnInput {
  if (input.kind === 'text') return { kind: 'text', text: counter.text(input.text, most), ...(input.heard === undefined ? {} : { heard: factsOf(input.heard) }) };
  // A token is compared and never read. One that the way in would change is no token of the gateway.
  if (input.kind === 'confirmation') return { kind: 'confirmation', token: counter.text(input.token, 1024) === input.token ? input.token : '', accepted: input.accepted === true };
  return { kind: 'ui_action', actionId: input.actionId, ...(input.value === undefined ? {} : { value: counter.value(input.value, most) }) };
}

/** The request as the engine may see it, and what was found on the way. */
export function takeIn(request: TurnRequest, maxInputChars: number): Intake {
  const counter = new Counter();
  const input = inputOf(request.input, counter, maxInputChars);
  return { request: { ...request, input }, findings: { cards: counter.cards, secrets: counter.secrets, ...(counter.blocked ? { blocked: counter.blocked } : {}) } };
}
