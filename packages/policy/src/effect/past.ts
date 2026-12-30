/**
 * A past request as rules can read it now. What was not kept reads as a value nothing can be said
 * about, and is noted: a condition that is still true or false is so in spite of it, and one that
 * is unknown may be unknown only because of it.
 */
import type { ActionDef, PolicyRequest, ReceiptAction } from '@ameen/kernel';
import { UNTOLD, factsOf, isTimeField, quantityOf, type FactSettings, type Facts, type Quantity } from '../rules/fields.js';
import type { KeptFacts } from './facts.js';

/** One request the ledger has a decision for. */
export interface PastRequest {
  /** Its receipt. */
  readonly id: string;
  /** When it was decided, in milliseconds. */
  readonly at: number;
  readonly action: ReceiptAction;
  /** Absent when they were never kept, are gone or were lost. */
  readonly facts?: KeptFacts;
  /** What the receipt alone says, for a request without facts. */
  readonly session?: string;
  readonly customer?: string;
}

/** There, and nothing else is known of it: every comparison with it is unknown. */
const KEPT_BACK: unknown = Object.freeze({});
/** In front of a field whose value is kept as a digest, for the operators that look inside a text. */
export const INSIDE = 'inside:';

export interface Reading {
  readonly request: PolicyRequest;
  readonly at: number;
  readonly facts: Facts;
  /** The fields that were asked for and could not be told, since it was last emptied. */
  readonly missed: Set<string>;
  /** `undefined`: not known. */
  readonly quantity: Quantity | undefined;
  readonly levelKnown: boolean;
}

/** The request policy was asked, as far as it was kept. Names stand where identifiers stood. */
function requestOf({ facts, action, at }: PastRequest): PolicyRequest {
  const { amount, ...kept }: Partial<KeptFacts['action']> = facts?.action ?? action;
  const slots = amount !== undefined ? [{ name: amount, type: 'amount', required: false, description: '' }] : [];
  return {
    action: { ...kept, slots } as unknown as ActionDef, args: facts?.args ?? {}, context: {}, actor: facts?.actor ?? { kind: 'system', id: '' }, customer: facts?.customer ?? { authLevel: 'anonymous' },
    channel: facts?.channel ?? { kind: '' }, sessionId: facts?.session ?? '', strategyLevel: facts?.level ?? 'L0', at: new Date(at).toISOString(),
  };
}

const RECEIPT_FIELDS: readonly string[] = ['action.id', 'action.version', 'action.access', 'action.riskTier'];

/** Whether what a path under `args` or `context` leads to was kept: `there` when it was there and is not. */
function heldBack({ left, context }: KeptFacts, path: string): 'there' | 'untold' | undefined {
  const [root, name = '', ...deeper] = path.split('.');
  // An argument is one value and no more: below it there is nothing, whatever it was.
  if (root === 'args') return deeper.length === 0 && left.includes(name) ? 'there' : undefined;
  return root === 'context' && context.includes(name) ? 'untold' : undefined;
}

function isQuantityKnown(facts: KeptFacts, settings: FactSettings): boolean {
  const slot = facts.action.amount;
  const paths = [settings.amount?.field ?? (slot === undefined ? undefined : `args.${slot}`), settings.amount?.currencyField];
  return paths.every((path) => path === undefined || heldBack(facts, path) === undefined);
}

export function readingOf(past: PastRequest, settings: FactSettings): Reading {
  const request = requestOf(past);
  const { facts: kept } = past;
  const at = kept ? Date.parse(kept.at) : past.at;
  const real = factsOf(request, at, settings);
  const missed = new Set<string>();
  const quantityKnown = kept !== undefined && isQuantityKnown(kept, settings);
  const miss = (path: string, value: unknown): unknown => {
    missed.add(path);
    return value;
  };
  const facts: Facts = (path) => {
    if (!kept) return past.action.id !== '' && (isTimeField(path) || RECEIPT_FIELDS.includes(path)) ? real(path) : miss(path, UNTOLD);
    if (path.startsWith(INSIDE)) {
      const field = path.slice(INSIDE.length);
      return real(field) === undefined ? undefined : miss(field, KEPT_BACK);
    }
    if (path.startsWith('amount.') && !quantityKnown) return miss(path, UNTOLD);
    const held = heldBack(kept, path);
    return held === undefined ? real(path) : miss(path, held === 'there' ? KEPT_BACK : UNTOLD);
  };
  return { request, at, facts, missed, quantity: quantityKnown ? quantityOf(request, settings.amount) : undefined, levelKnown: kept !== undefined };
}
