/** A run as staff see it: where it is, what it waits for and, for an approval, exactly what they decide on. Decision 0122. */
import { ErrorCodes, PlatformError, type CryptoRegistry, type DocumentQuery, type JsonObject, type LocalizedText } from '@ameen/kernel';
import type { PackView } from '../pack-view.js';
import type { RunEnd, RunRecord, WaitFor } from './types.js';
import { RunFault, argumentsOf, digestOf, stepOf } from './values.js';

export type RunState = WaitFor | 'nobody' | 'ended';
const STATES: readonly RunState[] = ['approval', 'event', 'time', 'customer', 'second', 'outcome', 'nobody', 'ended'];
const PAGE = 50;
const MOST = 200;

export interface RunListOptions {
  readonly waitsFor?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

/** What an approval covers, with the digest that is sent back with the decision. */
export interface ApprovalView {
  readonly action: { readonly id: string; readonly version?: string; readonly title?: LocalizedText; readonly riskTier?: string };
  readonly args: JsonObject;
  readonly digest: string;
  readonly askedAt?: string;
  readonly until: string;
  /** The action is another one now, or gone. A yes would come to nothing: the step fails. */
  readonly changed?: true;
}

export interface RunView {
  readonly id: string;
  readonly workflow: { readonly id: string; readonly title: LocalizedText; readonly version: string };
  readonly customerId: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  /** The step it is at, or ended at. */
  readonly at: string;
  readonly waitsFor: RunState;
  readonly waitsUntil?: string;
  readonly approval?: ApprovalView;
  /** Events that can still be reported for it. */
  readonly events: readonly string[];
  readonly outcome?: { readonly end: RunEnd; readonly reason?: string; readonly queue?: string };
}

export interface RunDetail extends RunView {
  readonly steps: RunRecord['history'];
  /** What the customer gave and what later steps read of results. */
  readonly given: RunRecord['values'];
  readonly requested?: { readonly action: string; readonly args: JsonObject; readonly since: string };
  readonly decisions: readonly { readonly step: string; readonly covers: string; readonly accepted: boolean; readonly by: string; readonly at: string }[];
  readonly receipts: readonly string[];
}

const invalid = (reason: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `runtime: ${reason}`, { details: { reason } });

/** The query of a list. The longest waiting first; of all runs, the newest. */
export function queryOf({ waitsFor, limit = PAGE, cursor }: RunListOptions): DocumentQuery {
  if (waitsFor !== undefined && !(STATES as readonly string[]).includes(waitsFor)) throw invalid('state_unknown');
  if (!Number.isInteger(limit) || limit < 1) throw invalid('limit_invalid');
  return {
    limit: Math.min(limit, MOST), ...(cursor === undefined ? {} : { cursor }), ...(waitsFor === undefined ? {} : { where: { waitsFor } }),
    orderBy: { field: 'startedAt', direction: waitsFor === undefined || waitsFor === 'ended' ? 'desc' : 'asc' },
  };
}

function approvalOf(crypto: CryptoRegistry, view: PackView, { flow, wait, waitsFor, values }: RunRecord): ApprovalView | undefined {
  if (waitsFor !== 'approval' || wait?.for !== 'approval') return undefined;
  const { digest = '', askedAt } = wait;
  const step = stepOf(flow, wait.covers ?? '');
  const action = view.actions.get(step?.action ?? '');
  const rest = { digest, ...(askedAt === undefined ? {} : { askedAt }), until: new Date(wait.until).toISOString() };
  const gone: ApprovalView = { action: { id: step?.action ?? '' }, args: {}, ...rest, changed: true };
  if (!step || !action) return gone;
  try {
    const args = argumentsOf(flow, step, action, values);
    // The digest is over what is shown here. Where it is not, nobody could know what they decide on.
    return { action: { id: action.id, version: action.version, title: action.title, riskTier: action.riskTier }, args, ...rest, ...(digestOf(crypto, action, args) === digest ? {} : { changed: true }) };
  } catch (error) {
    if (error instanceof RunFault) return gone;
    throw error;
  }
}

export function viewOf(crypto: CryptoRegistry, view: PackView, record: RunRecord): RunView {
  const { id, flow, customerId, startedAt, endedAt, at, waitsFor, wait, events, outcome } = record;
  const approval = approvalOf(crypto, view, record);
  const open = waitsFor === 'ended' ? [] : flow.steps.flatMap(({ event }) => (event === undefined || events.includes(event) ? [] : [event]));
  return {
    id, workflow: { id: flow.id, title: flow.title, version: flow.packVersion }, customerId, startedAt, ...(endedAt === '' ? {} : { endedAt }), at, waitsFor,
    ...(wait && waitsFor !== 'nobody' ? { waitsUntil: new Date(wait.until).toISOString() } : {}), ...(approval ? { approval } : {}), events: open, ...(outcome ? { outcome } : {}),
  };
}

export function detailOf(crypto: CryptoRegistry, view: PackView, record: RunRecord): RunDetail {
  const { history, values, sending, decisions, receipts } = record;
  return {
    ...viewOf(crypto, view, record), steps: history, given: values, ...(sending ? { requested: { action: sending.action, args: sending.args, since: sending.since } } : {}),
    decisions: decisions.map(({ step, covers, accepted, by, at }) => ({ step, covers, accepted, by, at })), receipts,
  };
}
