/**
 * Slot filling from an action's `slots` alone: which are still missing, what a text says about
 * them by the pack's hints, and how an answer to a question is read by the slot's type. A slot
 * bound to the customer's identity is never filled here: the action gateway sets it.
 */
import type { ActionDef, JsonObject, JsonValue, SlotDef } from '@ameen/kernel';
import { datesIn } from './grounding/dates.js';
import { NUMBER, canonicalNumber } from './grounding/numbers.js';
import { sayings } from './messages.js';
import type { ToolView } from './pack-view.js';
import type { Matcher } from './patterns.js';
import { fold, foldDigits } from './text.js';
import type { SlotValue } from './types.js';

/** The slot the runtime fills from the conversation itself (see `signals.ts`). */
export const SIGNALS_SLOT = 'signals';
const MAX_TEXT = 1000;
const slotPatterns = new Map<string, RegExp | null>();

/** The slots a customer can be asked for. */
export function askable(action: ActionDef): SlotDef[] {
  return action.slots.filter((slot) => slot.bind === undefined && slot.name !== SIGNALS_SLOT);
}

export function firstMissing(action: ActionDef, slots: Readonly<Record<string, SlotValue>>): SlotDef | undefined {
  return askable(action).find((slot) => slot.required && slots[slot.name] === undefined);
}

function fitsPattern(pattern: string, value: string): boolean {
  let compiled = slotPatterns.get(pattern);
  if (compiled === undefined) {
    try {
      compiled = new RegExp(pattern, 'u');
    } catch {
      compiled = null;
    }
    if (slotPatterns.size > 5000) slotPatterns.clear();
    slotPatterns.set(pattern, compiled);
  }
  return compiled?.test(value) ?? false;
}

function numberOf(slot: SlotDef, written: string): SlotValue | undefined {
  const [first] = foldDigits(written).match(NUMBER) ?? [];
  const canonical = first === undefined ? undefined : canonicalNumber(first);
  if (canonical === undefined) return undefined;
  const value = Number(canonical);
  if (slot.type === 'integer' && !Number.isInteger(value)) return undefined;
  if ((slot.minimum !== undefined && value < slot.minimum) || (slot.maximum !== undefined && value > slot.maximum)) return undefined;
  // An amount stays a decimal text, so no digit is lost on the way to the system.
  return slot.type === 'amount' ? canonical : value;
}

function enumOf(slot: SlotDef, written: string): SlotValue | undefined {
  const said = ` ${fold(written).replace(/[_-]/g, ' ')} `;
  return slot.values?.find((value) => said.includes(` ${fold(value).replace(/[_-]/g, ' ')} `));
}

function dateOf(slot: SlotDef, written: string): SlotValue | undefined {
  const full = datesIn(foldDigits(written)).flatMap(({ forms }) => forms).find((form) => /^\d{4}-\d{2}-\d{2}$/.test(form));
  if (full === undefined) return undefined;
  return slot.type === 'datetime' ? `${full}T00:00:00Z` : full;
}

/** A written value as the slot's type takes it, or `undefined` when it does not fit. */
export function valueFor(slot: SlotDef, written: string): SlotValue | undefined {
  const text = written.trim();
  if (text === '') return undefined;
  switch (slot.type) {
    case 'number': case 'integer': case 'amount': return numberOf(slot, text);
    case 'enum': return enumOf(slot, text);
    case 'boolean': return sayings.yes(text) || /^true$/i.test(text) ? true : sayings.no(text) || /^false$/i.test(text) ? false : undefined;
    case 'date': case 'datetime': return dateOf(slot, text);
    default: return text.length <= MAX_TEXT && (slot.pattern === undefined || fitsPattern(slot.pattern, text)) ? text : undefined;
  }
}

/** The choice a text means: the same text, the number of the choice, or the one choice that holds every word of it. */
export function choiceFor(options: readonly string[], written: string): string | undefined {
  const said = fold(written);
  const exact = options.find((option) => fold(option) === said);
  if (exact !== undefined) return exact;
  if (/^\d{1,2}$/.test(said) && Number(said) >= 1 && Number(said) <= options.length) return options[Number(said) - 1];
  const words = said.split(' ').filter((word) => word !== '');
  const holding = options.filter((option) => {
    const optionWords = fold(option).split(' ');
    return words.length > 0 && words.every((word) => optionWords.includes(word));
  });
  return holding.length === 1 ? holding[0] : undefined;
}

/** What the pack's hints find in a text for the slots that are still empty. The first pattern that matches gives the value. */
export function fromHints(action: ActionDef, tool: ToolView | undefined, text: Matcher, have: Readonly<Record<string, SlotValue>>, only?: readonly string[]): Record<string, SlotValue> {
  const found: Record<string, SlotValue> = {};
  for (const slot of askable(action)) {
    if (have[slot.name] !== undefined || (only && !only.includes(slot.name))) continue;
    for (const { pattern, value } of tool?.slotHints[slot.name]?.patterns ?? []) {
      const match = text.exec(pattern);
      if (!match) continue;
      const fitted = valueFor(slot, value ?? match[1] ?? match[0]);
      if (fitted !== undefined) found[slot.name] = fitted;
      break;
    }
    if (found[slot.name] === undefined && slot.type === 'enum') {
      const named = enumOf(slot, text.text);
      if (named !== undefined) found[slot.name] = named;
    }
  }
  return found;
}

/** The arguments of a request: the filled slots the action declares, and nothing else. Identity is left to the gateway. */
export function argumentsOf(action: ActionDef, slots: Readonly<Record<string, SlotValue>>): JsonObject {
  return Object.fromEntries(action.slots.filter((slot) => slot.bind === undefined && slots[slot.name] !== undefined).map((slot) => [slot.name, slots[slot.name] as SlotValue]));
}

/** The values at a path such as `/accounts/*​/label` in a result: the texts and numbers found there, as texts, each once. */
export function valuesAt(result: JsonValue, path: string): string[] {
  let found: JsonValue[] = [result];
  for (const part of path.split('/').slice(1)) {
    const name = part.replace(/~1/g, '/').replace(/~0/g, '~');
    found = found.flatMap((value): JsonValue[] => {
      if (Array.isArray(value)) return name === '*' ? [...value] : /^\d+$/.test(name) && value[Number(name)] !== undefined ? [value[Number(name)] as JsonValue] : [];
      if (typeof value !== 'object' || value === null) return [];
      const record = value as Readonly<Record<string, JsonValue>>;
      return name === '*' ? Object.values(record) : Object.hasOwn(record, name) ? [record[name] as JsonValue] : [];
    });
  }
  return [...new Set(found.filter((value): value is string | number => typeof value === 'string' || typeof value === 'number').map(String))].slice(0, 20);
}
