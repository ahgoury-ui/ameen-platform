/**
 * What a plan is, and what it makes of the figures of a period. A plan is data that the operator
 * wrote: names, amounts and what is included. No amount is ours, none passes through floating
 * point, and none is rounded; tax is the business of the system that sends the invoice.
 */
import type { JsonObject, LocalizedText } from '@ameen/kernel';
import { ZERO, addDecimal, formatDecimal, parseDecimal, type Decimal } from '@ameen/policy';
import { NO_CHANNEL, type Figures } from '@ameen/trust';
import { invalid } from '../input.js';

export const EDITIONS = Object.freeze(['cloud', 'dedicated', 'private'] as const);
/** What is switched on for a tenant and may be part of a plan. Nothing that protects a tenant or its customers is ever in this list. */
export const FEATURES = Object.freeze(['voice', 'whatsapp', 'calls'] as const);
export type Feature = (typeof FEATURES)[number];
/** What may be at an end when the included amount is. An action is never refused for a plan, and neither is a message to a person of the tenant. */
export const MAY_STOP = Object.freeze(['conversations', 'turns', 'voiceMinutes', 'callMinutes'] as const);
export type Stopping = (typeof MAY_STOP)[number];
const PLAIN = Object.freeze([...MAY_STOP, 'actions'] as const);
const MESSAGES = 'messages.';
export const WARN_AT = 80;

export interface Terms {
  readonly included: number;
  /** A price for each one above, or that nothing new is begun. */
  readonly above: 'stop' | { readonly price: string };
}
export interface Plan {
  readonly id: string;
  readonly title: LocalizedText;
  readonly edition: (typeof EDITIONS)[number];
  readonly currency: string;
  /** For each period, whatever is used. */
  readonly fee: string;
  readonly features: readonly Feature[];
  /** By measure: `conversations`, `turns`, `actions`, `voiceMinutes`, `callMinutes` or `messages.<kind of channel>`. */
  readonly measures: Readonly<Record<string, Terms>>;
  /** At which part of what is included the tenant is told, in percent. */
  readonly warnAtPercent?: number;
}
export interface PlanVersion extends Plan {
  readonly version: number;
}

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const CURRENCY = /^[A-Z]{3}$/;
const PRICE = /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/;
const CHANNEL = /^[a-z][a-z_]{0,19}$/;
const MOST_MEASURES = 12;
const MOST_INCLUDED = 1_000_000_000;

const wrong = (what: string): Error => invalid(`the plan: ${what}`);
function objectOf(value: unknown, what: string, keys: readonly string[], optional: readonly string[] = []): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong(`${what} is not an object`);
  for (const key of Object.keys(value)) if (!keys.includes(key) && !optional.includes(key)) throw wrong(`${what} has no field ${key.slice(0, 40)}`);
  for (const key of keys) if (!Object.hasOwn(value, key)) throw wrong(`${what} names no ${key}`);
  return value as JsonObject;
}
const matches = (value: unknown, pattern: RegExp, what: string): string => {
  if (typeof value !== 'string' || !pattern.test(value)) throw wrong(`${what} is not usable`);
  return value;
};

function termsOf(measure: string, value: unknown): Terms {
  const isPlain = (PLAIN as readonly string[]).includes(measure);
  const channel = measure.startsWith(MESSAGES) ? measure.slice(MESSAGES.length) : undefined;
  if (!isPlain && (channel === undefined || !CHANNEL.test(channel) || channel === NO_CHANNEL)) throw wrong(`${measure.slice(0, 40)} is nothing a plan can name`);
  const { included, above } = objectOf(value, measure, ['included', 'above']);
  if (!Number.isSafeInteger(included) || (included as number) < 0 || (included as number) > MOST_INCLUDED) throw wrong(`what ${measure} includes is not a whole number`);
  if (above === 'stop') {
    if (!(MAY_STOP as readonly string[]).includes(measure)) throw wrong(`${measure} cannot stop anything: it can only be charged`);
    return { included: included as number, above };
  }
  return { included: included as number, above: { price: matches(objectOf(above, `above ${measure}`, ['price'])['price'], PRICE, `the price of ${measure}`) } };
}

/** The checked plan. Refuses what is not one, and says what is wrong. */
export function readPlan(value: unknown): Plan {
  const plan = objectOf(value, 'it', ['id', 'title', 'edition', 'currency', 'fee', 'features', 'measures'], ['warnAtPercent']);
  const title = objectOf(plan['title'], 'the title', ['en', 'ar']);
  for (const text of Object.values(title)) if (typeof text !== 'string' || text.trim() === '' || text.length > 80) throw wrong('a title is not usable');
  if (!(EDITIONS as readonly unknown[]).includes(plan['edition'])) throw wrong(`the edition is one of ${EDITIONS.join(', ')}`);
  const { features, warnAtPercent } = plan;
  if (!Array.isArray(features) || new Set(features).size !== features.length || features.some((one) => !(FEATURES as readonly unknown[]).includes(one))) throw wrong(`features are of ${FEATURES.join(', ')}`);
  if (warnAtPercent !== undefined && (!Number.isSafeInteger(warnAtPercent) || (warnAtPercent as number) < 1 || (warnAtPercent as number) > 99)) throw wrong('warnAtPercent is from 1 to 99');
  const given = plan['measures'];
  if (typeof given !== 'object' || given === null || Array.isArray(given) || Object.keys(given).length > MOST_MEASURES) throw wrong('the measures are not usable');
  return {
    id: matches(plan['id'], ID, 'the id'), title: title as LocalizedText, edition: plan['edition'] as Plan['edition'], currency: matches(plan['currency'], CURRENCY, 'the currency'), fee: matches(plan['fee'], PRICE, 'the fee'),
    features: features as Feature[], measures: Object.fromEntries(Object.entries(given).map(([measure, terms]) => [measure, termsOf(measure, terms)])), ...(warnAtPercent === undefined ? {} : { warnAtPercent: warnAtPercent as number }),
  };
}

const MINUTE_MS = 60_000;
/** How much of a measure the figures hold. Never below nothing, and a minute that was begun is one, once for the whole period. */
export function usedOf(figures: Figures, measure: string): number {
  const channel = measure.startsWith(MESSAGES) ? measure.slice(MESSAGES.length) : undefined;
  const used = channel !== undefined ? (Object.hasOwn(figures.messages, channel) ? (figures.messages[channel] ?? 0) : 0)
    : measure === 'voiceMinutes' ? Math.ceil((figures.heardMs + figures.spokenMs) / MINUTE_MS)
    : measure === 'callMinutes' ? Math.ceil(figures.callMs / MINUTE_MS)
    : figures[measure as 'conversations' | 'turns' | 'actions'];
  return Math.max(0, used);
}

export interface Line {
  /** A measure, or `fee`. */
  readonly what: string;
  readonly used: number;
  readonly included: number;
  /** How much is charged for. */
  readonly above: number;
  readonly price: string;
  readonly amount: string;
}
export interface Lines {
  readonly currency: string;
  readonly lines: readonly Line[];
  readonly total: string;
}

const trimmed = ({ units, scale }: Decimal): Decimal => (scale > 0 && units % 10n === 0n ? trimmed({ units: units / 10n, scale: scale - 1 }) : { units, scale });
const decimalOf = (text: string): Decimal => parseDecimal(text) as Decimal;

/** The lines of a period, by the plan it is charged by: the fee, and each measure of the plan by its name. The same figures and the same plan give the same lines wherever they are made. */
export function linesOf(plan: Plan, figures: Figures): Lines {
  const measured = Object.entries(plan.measures).sort(([a], [b]) => (a < b ? -1 : 1)).map(([what, { included, above: beyond }]): Line => {
    const used = usedOf(figures, what);
    const above = beyond === 'stop' ? 0 : Math.max(0, used - included);
    const price = beyond === 'stop' ? '0' : beyond.price;
    const { units, scale } = decimalOf(price);
    return { what, used, included, above, price, amount: formatDecimal(trimmed({ units: units * BigInt(above), scale })) };
  });
  const lines: Line[] = [{ what: 'fee', used: 1, included: 0, above: 1, price: plan.fee, amount: formatDecimal(trimmed(decimalOf(plan.fee))) }, ...measured];
  return { currency: plan.currency, lines, total: formatDecimal(trimmed(lines.map(({ amount }) => decimalOf(amount)).reduce(addDecimal, ZERO))) };
}

export type Standing = 'within' | 'near' | 'reached';
/** How a measure stands: told at the part the plan says, and once everything that is included is used. */
export function standingOf({ measures, warnAtPercent = WARN_AT }: Plan, figures: Figures, measure: string): Standing {
  const terms = measures[measure];
  if (!terms) return 'within';
  const used = usedOf(figures, measure);
  if (used >= terms.included) return 'reached';
  return used * 100 >= terms.included * warnAtPercent ? 'near' : 'within';
}
