/**
 * Slot filling from an action's `slots` alone: which are still missing, what a text says about
 * them by the pack's hints, and how an answer to a question is read by the slot's type. A slot
 * bound to the customer's identity is never filled here: the action gateway sets it.
 */
import type { ActionDef, JsonObject, JsonValue, SlotDef } from '@ameen/kernel';
import { arabicFold } from './grounding/arabic.js';
import { powerOf } from './grounding/number-words.js';
import { canonicalNumber } from './grounding/numbers.js';
import { sayings } from './messages.js';
import { moneyBeside, withoutOwn, type OwnMoney } from './money.js';
import type { ToolView } from './pack-view.js';
import type { Matcher } from './patterns.js';
import { accountIdSpans, fold, foldDigits, wordsOf } from './text.js';
import type { SlotValue } from './types.js';
import { dateFrom, dateSaid, dateTimeFrom, momentSaid, type When } from './when.js';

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

const WHOLE_NUMBER = /^([-+−]?)(\d{1,3}(?:[,٬]\d{3})+|\d+)(?:[.٫](\d+))?$/u;

/**
 * A number, when the text is a number and nothing else: digits of any script, thousands in groups
 * of three, a decimal point and a sign. "about 500", "500 or 600", "2k", "1,5" and "500 USD" are
 * not numbers here: the question is asked again. Only the currency the action counts in may stand
 * beside an amount (`withoutOwn`): an amount in another one is another amount.
 */
function numberOf(slot: SlotDef, written: string): SlotValue | undefined {
  const match = WHOLE_NUMBER.exec(foldDigits(written).trim());
  if (!match) return undefined;
  const [, sign = '', whole = '', fraction] = match;
  const negative = sign === '-' || sign === '−';
  const canonical = canonicalNumber(`${whole}${fraction === undefined ? '' : `.${fraction}`}`);
  if (canonical === undefined) return undefined;
  const value = Number(canonical) * (negative ? -1 : 1);
  if (!Number.isFinite(value) || (slot.type === 'integer' && !Number.isSafeInteger(value))) return undefined;
  if ((slot.minimum !== undefined && value < slot.minimum) || (slot.maximum !== undefined && value > slot.maximum)) return undefined;
  // An amount stays a decimal text, so no digit is lost on the way to the system. It is never negative.
  if (slot.type === 'amount') return negative ? undefined : canonical;
  // A number that the system would receive changed is not sent.
  return String(Math.abs(value)) === canonical ? value : undefined;
}

/** One of the slot's values, named in the text as a whole word. A text that names two of them names none. */
function enumOf(slot: SlotDef, written: string): SlotValue | undefined {
  const said = ` ${fold(written).replace(/[_-]/g, ' ')} `;
  const named = (slot.values ?? []).filter((value) => said.includes(` ${fold(value).replace(/[_-]/g, ' ')} `));
  // A value that is part of a longer one that was also named ("card" in "gift card") does not count twice.
  const longest = named.filter((value) => !named.some((other) => other !== value && fold(other).includes(fold(value))));
  return longest.length === 1 ? longest[0] : undefined;
}

/** A written value as the slot's type takes it, or `undefined` when it does not say exactly one value of that type. `own` is the currency the action counts in. */
export function valueFor(slot: SlotDef, written: string, when: When, own?: OwnMoney): SlotValue | undefined {
  const text = written.trim();
  if (text === '') return undefined;
  switch (slot.type) {
    case 'amount': return numberOf(slot, withoutOwn(text, own));
    case 'number': case 'integer': return numberOf(slot, text);
    case 'enum': return enumOf(slot, text);
    case 'boolean': return sayings.yes(text) || /^true$/i.test(text) ? true : sayings.no(text) || /^false$/i.test(text) ? false : undefined;
    case 'date': return dateFrom(text, when);
    case 'datetime': return dateTimeFrom(text, when);
    default: {
      if (text.length > MAX_TEXT) return undefined;
      if (slot.pattern === undefined || fitsPattern(slot.pattern, text)) return text;
      // An account identifier written in groups is the same one without the spaces. Nothing else is joined: a sentence without its spaces would fit many a pattern.
      const [id] = accountIdSpans(text);
      const joined = id?.start === 0 && id.end === text.length ? text.replace(/ /g, '') : text;
      return joined !== text && fitsPattern(slot.pattern, joined) ? joined : undefined;
    }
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

const FIGURE = /\d(?:[\d.,٬٫]*\d)?/gu;

/**
 * Whether what was found for a number is one whole number of the text, with nothing beside it that
 * makes it another value: no further digit or fraction, no minus, no magnitude, and no currency
 * but the action's own. "500" in "500 USD", "500k", "-500" and "5000" is not taken: the question
 * is asked. `pattern` is that of the hint that found it.
 */
function wholeFigure(text: string, match: RegExpExecArray, own: OwnMoney | undefined, pattern = ''): boolean {
  const [before, after] = [text.slice(0, match.index), text.slice(match.index + match[0].length)];
  // Digits beside it, also as a group of thousands after a space ("5 000"), and a minus or a dash.
  if (/\p{N}[.,٫٬]?$/u.test(before) || /^(?:[.,٫٬]?\p{N}|\s\p{N}{3}(?!\p{N}))/u.test(after) || /[\p{Pd}\u2212]\s?$/u.test(before)) return false;
  if (/\p{N}\s$/u.test(before) && /^\p{N}{3}(?!\p{N})/u.test(match[0])) return false;
  const next = /^\s{0,2}(\p{L}+)/u.exec(arabicFold(after))?.[1]?.toLowerCase() ?? '';
  // After 11 to 99 the Arabic word for a magnitude ends in an alif: "50 ألفا".
  if (/^(?:k|m|b|grand)$/.test(next) || [next, next.replace(/ا$/u, '')].some((word) => powerOf(word) !== undefined)) return false;
  return moneyBeside(before, after, own, pattern) !== 'other';
}

/** The figures of a text, each with the currency beside it. */
const figuresIn = (text: string, own: OwnMoney | undefined) => [...text.matchAll(FIGURE)].map((match) => ({ match, money: moneyBeside(text.slice(0, match.index), text.slice(match.index + match[0].length), own) }));

/** Whether a text gives a figure in another currency than the action counts in. */
export const inOtherMoney = (text: string, own: OwnMoney | undefined): boolean => own !== undefined && figuresIn(foldDigits(text), own).some(({ money }) => money === 'other');

/** The one figure of a text that has the action's own currency beside it, when no figure has another one: "٥٠٠ درهم", "1,500.50 AED". */
function inOwnMoney(written: string, own: OwnMoney | undefined): string | undefined {
  if (!own) return undefined;
  const text = foldDigits(written);
  const [only, ...more] = figuresIn(text, own).filter(({ money }) => money !== 'none');
  return only?.money === 'own' && more.length === 0 && wholeFigure(text, only.match, own) ? only.match[0] : undefined;
}

const FIGURES: ReadonlySet<string> = new Set(['number', 'integer', 'amount']);

/** What the patterns of a slot find in a text. The first that matches gives the value. */
function byPatterns(slot: SlotDef, tool: ToolView | undefined, text: Matcher, when: When): SlotValue | undefined {
  for (const { pattern, value } of tool?.slotHints[slot.name]?.patterns ?? []) {
    const match = text.exec(pattern);
    if (!match) continue;
    if (value === undefined && FIGURES.has(slot.type) && !wholeFigure(text.text, match, slot.type === 'amount' ? tool?.currency : undefined, pattern)) return undefined;
    return valueFor(slot, value ?? match[1] ?? match[0], when, tool?.currency);
  }
  return undefined;
}

/** What the pack's hints find in a text for the slots that are still empty. */
export function fromHints(action: ActionDef, tool: ToolView | undefined, text: Matcher, have: Readonly<Record<string, SlotValue>>, when: When, only?: readonly string[]): Record<string, SlotValue> {
  const found: Record<string, SlotValue> = {};
  const amounts = askable(action).filter((slot) => slot.type === 'amount' && tool?.slotHints[slot.name] !== undefined);
  for (const slot of askable(action)) {
    if (have[slot.name] !== undefined || (only && !only.includes(slot.name))) continue;
    let value = byPatterns(slot, tool, text, when);
    if (value === undefined && slot.type === 'enum') value = enumOf(slot, text.text);
    // An amount as customers write it, where the pack looks for just one in a text and its pattern does not know that form.
    if (value === undefined && amounts.length === 1 && amounts[0] === slot) value = valueFor(slot, inOwnMoney(text.text, tool?.currency) ?? '', when);
    if (value !== undefined) found[slot.name] = value;
  }
  return found;
}

/** Whether a text holds another, word for word. */
const standsIn = (text: string, written: string): boolean => wordsOf(written).length > 0 && ` ${wordsOf(text).join(' ')} `.includes(` ${wordsOf(written).join(' ')} `);
/** A figure without what only groups it, and without the zeros behind its point. */
const plainFigure = (written: string): string => foldDigits(written).replace(/[,٬\s]/gu, '').replace('٫', '.').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

/** Whether a figure stands in a text as a whole figure: not as a part of another, and with no other currency or magnitude beside it that makes it another value. */
function figureStandsIn(text: string, written: string, own: OwnMoney | undefined): boolean {
  const folded = foldDigits(text);
  return [...folded.matchAll(FIGURE)].some((match) => plainFigure(match[0]) === plainFigure(written) && wholeFigure(folded, match, own));
}

/**
 * What the customer's own message says for a slot whose values are not written as they are: a
 * choice, a yes, a day or a moment. It is read here without the model, and one that is not said, or
 * not said clearly, is not there.
 */
function readFrom(slot: SlotDef, text: string, when: When): SlotValue | undefined {
  switch (slot.type) {
    case 'enum': return enumOf(slot, wordsOf(text).join(' '));
    case 'date': return dateSaid(text, when);
    case 'datetime': return momentSaid(text, when);
    // A yes or a no is said to a question. In a request only the hints of the pack can find one, and they are read beside this.
    default: return undefined;
  }
}

/**
 * The values a model gave for a change, as far as the customer's message holds them. A text, a
 * number or an amount has to stand there as it is; a choice, a day or a moment has to be what the
 * message is read to say without the model. What is left out is asked of the customer, and what
 * the packs' own hints find goes before it.
 */
export function saidValues(action: ActionDef, given: JsonObject, text: string, when: When, currency?: OwnMoney): Record<string, SlotValue> {
  return Object.fromEntries(askable(action).flatMap((slot): [string, SlotValue][] => {
    const value = Object.hasOwn(given, slot.name) ? given[slot.name] : undefined;
    if (typeof value !== 'string' && typeof value !== 'number') return [];
    const written = String(value);
    const own = slot.type === 'amount' ? currency : undefined;
    const fitted = valueFor(slot, written, when, own);
    const said = slot.type === 'string' ? standsIn(text, written) : FIGURES.has(slot.type) ? figureStandsIn(text, String(fitted), own) : fitted === readFrom(slot, text, when);
    return fitted === undefined || !said ? [] : [[slot.name, fitted]];
  }));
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
