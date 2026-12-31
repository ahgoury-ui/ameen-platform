/**
 * Arguments are checked against the action's slots before anything else looks at them. They come
 * from a model, so nothing about them is taken on trust: only declared names, only single values
 * of the declared type, within bounds. An argument that names whose data is touched is set here
 * from the authenticated customer and never taken from what was sent.
 */
import { ErrorCodes, canonicalJson, isLineId, type ActionDef, type CustomerRef, type ErrorCode, type JsonObject, type JsonValue, type SlotDef } from '@ameen/kernel';
import { isRecord } from './common.js';

export interface ArgumentLimits {
  /** The canonical JSON of all arguments, in UTF-8 bytes. */
  readonly maxArgumentBytes: number;
  /** One text argument, in UTF-16 units. */
  readonly maxTextChars: number;
}

export type ArgumentCheck =
  | { readonly ok: true; readonly args: JsonObject }
  /** `stage`: a missing identity is a precondition; everything else is the arguments' own fault. */
  | { readonly ok: false; readonly stage: 'validation' | 'precondition'; readonly code: ErrorCode; readonly reason: string };

const MAX_SLOTS = 64;
const SLOT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const DECIMAL = /^\d{1,18}(\.\d{1,9})?$/;

const refuse = (reason: string, stage: 'validation' | 'precondition' = 'validation', code: ErrorCode = ErrorCodes.VALIDATION_FAILED): ArgumentCheck => ({ ok: false, stage, code, reason });

function isDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Whether the value is of the slot's type. Lists and objects are of no type: an argument is one value. */
function fitsType(slot: SlotDef, value: JsonValue, maxTextChars: number): boolean {
  const text = typeof value === 'string' && value.length <= maxTextChars && value.isWellFormed() ? value : undefined;
  switch (slot.type) {
    case 'string':
      return text !== undefined;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return text !== undefined && isDate(text);
    case 'datetime':
      return text !== undefined && DATETIME.test(text) && Number.isFinite(Date.parse(text));
    case 'enum':
      return text !== undefined && Array.isArray(slot.values) && slot.values.includes(text);
    case 'amount':
      return (text !== undefined && DECIMAL.test(text)) || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
    default:
      return false;
  }
}

function withinBounds(slot: SlotDef, value: JsonValue): boolean {
  const number = typeof value === 'number' ? value : slot.type === 'amount' ? Number(value) : undefined;
  if (number !== undefined && ((slot.minimum !== undefined && number < slot.minimum) || (slot.maximum !== undefined && number > slot.maximum))) return false;
  if (slot.pattern !== undefined && typeof value === 'string' && !new RegExp(slot.pattern, 'u').test(value)) return false;
  return true;
}

/** Why the slots of an action cannot be used to check anything, or `undefined`. A definition that cannot be read protects nothing. */
function slotsProblem(action: ActionDef): string | undefined {
  if (!Array.isArray(action.slots) || action.slots.length > MAX_SLOTS) return 'action_slots_invalid';
  const names = new Set<string>();
  for (const slot of action.slots as readonly unknown[]) {
    if (!isRecord(slot)) return 'action_slots_invalid';
    const { name, bind, type, pattern } = slot;
    if (typeof name !== 'string' || !SLOT_NAME.test(name) || names.has(name)) return 'action_slots_invalid';
    names.add(name);
    if (bind !== undefined && (bind !== 'customer.id' || type !== 'string')) return 'action_slots_invalid';
    if (pattern !== undefined) {
      try {
        new RegExp(pattern as string, 'u');
      } catch {
        return 'action_slots_invalid';
      }
    }
  }
  return undefined;
}

/** The argument a bound slot gets, or the refusal. */
function bound(sent: JsonValue | undefined, customer: CustomerRef): ArgumentCheck | string {
  const id = customer.id;
  if (typeof id !== 'string' || id === '' || customer.authLevel === 'anonymous') return refuse('customer_not_identified', 'precondition', ErrorCodes.UNAUTHENTICATED);
  // The id of a line says which telephone it is. It is no customer of the tenant's systems, and is not given to them as one.
  if (isLineId(id)) return refuse('customer_not_identified', 'precondition', ErrorCodes.UNAUTHENTICATED);
  // Another value than the caller's own is an attempt to reach someone else's data, whoever made it. It is refused and recorded, not corrected.
  if (sent !== undefined && sent !== null && sent !== id) return refuse('identity_argument_mismatch');
  return id;
}

/**
 * Checks what was received and returns the arguments the request runs with: a fresh object with
 * the declared slots only, identity slots set from the customer.
 */
export function checkArguments(action: ActionDef, received: unknown, customer: CustomerRef, limits: ArgumentLimits): ArgumentCheck {
  const broken = slotsProblem(action);
  if (broken) return refuse(broken);
  if (!isRecord(received)) return refuse('arguments_not_an_object');
  let size: number;
  try {
    size = Buffer.byteLength(canonicalJson(received));
  } catch {
    return refuse('arguments_not_json');
  }
  if (size > limits.maxArgumentBytes) return refuse('arguments_too_large');
  const slots = new Map(action.slots.map((slot) => [slot.name, slot]));
  if (Object.keys(received).some((name) => !slots.has(name))) return refuse('argument_unknown');
  const args: Record<string, JsonValue> = {};
  for (const slot of action.slots) {
    const sent = Object.hasOwn(received, slot.name) ? (received[slot.name] as JsonValue | undefined) : undefined;
    if (slot.bind !== undefined) {
      const value = bound(sent, customer);
      if (typeof value !== 'string') return value;
      args[slot.name] = value;
      continue;
    }
    if (sent === undefined || sent === null) {
      if (slot.required) return refuse('argument_missing');
      continue;
    }
    if (!fitsType(slot, sent, limits.maxTextChars)) return refuse('argument_type');
    if (!withinBounds(slot, sent)) return refuse('argument_out_of_bounds');
    args[slot.name] = sent;
  }
  return { ok: true, args: Object.freeze(args) };
}
