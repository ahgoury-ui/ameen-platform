/**
 * The facts a rule may read. Roots are fixed: `args`, `context`, `customer`, `channel`, `actor`,
 * `action`, `strategy`, `session`, `time` and `amount`. Under `args` and `context` any path is
 * accepted, because their shape belongs to the action; everywhere else only the fields listed here.
 */
import { AUTH_LEVELS, AUTONOMY_LEVELS, RISK_TIERS, type PolicyRequest } from '@ameen/kernel';
import { parseDecimal } from '../decimal.js';
import type { QuantityBinding } from './types.js';

export type FieldKind = 'text' | 'boolean' | 'number' | 'decimal' | 'date' | 'clock' | 'auth_level' | 'risk_tier' | 'autonomy' | 'dynamic';

/** Values with an order of their own, least first. */
export const ORDERED_VALUES: Readonly<Partial<Record<FieldKind, readonly string[]>>> = Object.freeze({
  auth_level: AUTH_LEVELS,
  risk_tier: RISK_TIERS,
  autonomy: AUTONOMY_LEVELS,
});

const FIXED_FIELDS: Readonly<Record<string, FieldKind>> = Object.freeze({
  'customer.id': 'text',
  'customer.authLevel': 'auth_level',
  'channel.kind': 'text',
  'channel.address': 'text',
  'actor.kind': 'text',
  'actor.id': 'text',
  'actor.onBehalfOf.kind': 'text',
  'actor.onBehalfOf.id': 'text',
  'action.id': 'text',
  'action.version': 'text',
  'action.access': 'text',
  'action.riskTier': 'risk_tier',
  'action.dataClassification': 'text',
  'action.idempotent': 'boolean',
  'strategy.level': 'autonomy',
  'session.id': 'text',
  'time.hour': 'number',
  'time.minute': 'number',
  'time.dayOfWeek': 'number',
  'time.date': 'date',
  'time.clock': 'clock',
  'amount.value': 'decimal',
  'amount.currency': 'text',
});

const DYNAMIC_PATH = /^(args|context)(\.[A-Za-z0-9_-]{1,64}){1,8}$/;

/** The kind of a field, or `undefined` for a path no rule may use. */
export function fieldKind(path: string): FieldKind | undefined {
  if (Object.hasOwn(FIXED_FIELDS, path)) return FIXED_FIELDS[path];
  return DYNAMIC_PATH.test(path) ? 'dynamic' : undefined;
}

export const isDynamicPath = (path: string): boolean => DYNAMIC_PATH.test(path);
export const isTimeField = (path: string): boolean => path.startsWith('time.');

/** Follows own properties only; anything else on the way is "not there". */
function walk(root: unknown, segments: readonly string[]): unknown {
  let current = root;
  for (const segment of segments) {
    if (typeof current !== 'object' || current === null || Array.isArray(current) || !Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

const WEEKDAYS: Readonly<Record<string, number>> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Throws a `RangeError` for a zone the runtime does not know. */
export function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
    if (formatters.size < 64) formatters.set(timeZone, formatter);
  }
  return formatter;
}

interface LocalTime {
  readonly hour: number;
  readonly minute: number;
  readonly dayOfWeek: number;
  readonly date: string;
}

/** The wall-clock time of an instant in a zone. Monday is 1, Sunday is 7. */
export function localTime(atMs: number, timeZone: string): LocalTime {
  const parts: Record<string, string> = {};
  for (const part of zoneFormatter(timeZone).formatToParts(new Date(atMs))) parts[part.type] = part.value;
  return {
    hour: Number(parts['hour']),
    minute: Number(parts['minute']),
    dayOfWeek: WEEKDAYS[parts['weekday'] ?? ''] ?? 0,
    date: `${parts['year']}-${parts['month']}-${parts['day']}`,
  };
}

export interface Quantity {
  /** The value as it was given, when it reads as an exact decimal. */
  readonly value?: string | number;
  readonly currency?: string;
}

/** The quantity a request carries: from the bound field, or from the action's first slot of type `amount`. */
export function quantityOf(request: PolicyRequest, binding: QuantityBinding | undefined): Quantity {
  const slot = request.action.slots.find((candidate) => candidate.type === 'amount');
  const field = binding?.field ?? (slot ? `args.${slot.name}` : undefined);
  if (field === undefined) return {};
  let raw = readPath(request, field);
  let currency: unknown;
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    currency = Object.hasOwn(record, 'currency') ? record['currency'] : undefined;
    raw = Object.hasOwn(record, 'value') ? record['value'] : Object.hasOwn(record, 'amount') ? record['amount'] : undefined;
  }
  if (binding?.currencyField !== undefined) currency = readPath(request, binding.currencyField);
  const value = (typeof raw === 'string' || typeof raw === 'number') && parseDecimal(raw) ? raw : undefined;
  return { ...(value === undefined ? {} : { value }), ...(typeof currency === 'string' && currency.length > 0 ? { currency } : {}) };
}

function readPath(request: PolicyRequest, path: string): unknown {
  const [root, ...rest] = path.split('.');
  return walk(root === 'args' ? request.args : root === 'context' ? request.context : undefined, rest);
}

export interface FactSettings {
  readonly timeZone?: string;
  readonly amount?: QuantityBinding;
}

/** A fact of the past of which it is not known whether it was there. No decision ever meets it: a trial over past requests does. */
export const UNTOLD: unique symbol = Symbol('untold');

/** Reads one field of a request. `undefined` means the fact is not there. */
export type Facts = (path: string) => unknown;

export function factsOf(request: PolicyRequest, atMs: number, settings: FactSettings): Facts {
  let time: LocalTime | undefined;
  let quantity: Quantity | undefined;
  const fixed: Readonly<Record<string, () => unknown>> = {
    customer: () => request.customer,
    channel: () => request.channel,
    actor: () => request.actor,
    action: () => request.action,
    strategy: () => ({ level: request.strategyLevel }),
    session: () => ({ id: request.sessionId }),
    amount: () => (quantity ??= quantityOf(request, settings.amount)),
    time: () => {
      if (settings.timeZone === undefined) return undefined;
      time ??= localTime(atMs, settings.timeZone);
      return { ...time, clock: time.hour * 60 + time.minute };
    },
  };
  return (path) => {
    if (isDynamicPath(path)) return readPath(request, path);
    if (!Object.hasOwn(FIXED_FIELDS, path)) return undefined;
    const [root = '', ...rest] = path.split('.');
    return walk(fixed[root]?.(), rest);
  };
}
