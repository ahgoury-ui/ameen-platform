/**
 * How a turn ends when it does not end the ordinary way: taken up again with nobody there, stopped
 * in the middle, or with the answer of an earlier turn still to be told. Whatever happens to a
 * turn, what the gateway did in it is told.
 */
import { ErrorCodes, publicMessageFor, type ErrorCode, type TurnResponse } from '@ameen/kernel';
import { basePart } from './act.js';
import type { Ending } from './context.js';
import { closing } from './gate.js';
import { say } from './messages.js';
import type { Notice } from './session.js';
import type { Part, TurnContext } from './types.js';

const NOWHERE = { text: '', route: { decidedBy: 'none' as const, confidence: 0 }, slots: {} };

/**
 * The parts of a turn that was taken up again. A question or a confirmation it would end in was
 * never seen by the customer, so it is not left open for a message that was written before it: a
 * confirmation of the gateway is closed there, and the customer is told to ask again.
 */
export async function withoutUnseen(ctx: TurnContext, parts: readonly Part[]): Promise<Part[]> {
  const { pending } = ctx.dialogue;
  const action = pending ? ctx.view.actions.get(pending.action) : undefined;
  if (pending && action) await closing(ctx, { token: pending.token, ...(pending.key === undefined ? {} : { key: pending.key }), action, level: pending.level });
  const interrupted = { code: ErrorCodes.UNAVAILABLE, message: publicMessageFor(ErrorCodes.UNAVAILABLE), retryable: true };
  const kept = parts.filter(({ outcome }) => outcome !== 'queued');
  let said = false;
  return kept.flatMap((part): Part[] => {
    if (part.outcome !== 'asked' && part.outcome !== 'confirmation') return [part];
    if (said) return [];
    said = true;
    const { confirmation: _unseen, askedSlot: _unasked, ...rest } = part;
    return [{ ...rest, outcome: 'failed', status: 'failed', text: say('interrupted', ctx.locale), ui: [], error: interrupted }];
  });
}

/**
 * The parts of a turn that could not go on: what the gateway did before that, then what is not
 * known, then why it ended. `stopped`: the kill switch; `failed`: anything else.
 */
export function brokenParts(ctx: TurnContext, how: 'stopped' | 'failed'): Part[] {
  const fixed = (id: 'stopped' | 'interrupted' | 'interruptedRest' | 'interruptedUnknown', code: ErrorCode, outcome: Part['outcome']): Part =>
    basePart(NOWHERE, { outcome, status: outcome === 'refused' ? 'refused' : 'failed', text: say(id, ctx.locale), error: { code, message: publicMessageFor(code), retryable: code === ErrorCodes.UNAVAILABLE } });
  const done = ctx.told.filter((part) => part.acted === true).map((part) => ({ ...part, rewordable: false }));
  // A write or a yes that was started and has no answer on record may have been carried out.
  const open = ctx.journal.steps().some(({ kind, answered }) => !answered && (kind === 'action.write' || kind === 'action.confirm'));
  const tail: Part[] = [];
  if (open) tail.push(fixed('interruptedUnknown', ErrorCodes.OUTCOME_UNKNOWN, 'failed'));
  else if (how === 'failed') tail.push(fixed(done.length > 0 ? 'interruptedRest' : 'interrupted', ErrorCodes.UNAVAILABLE, 'failed'));
  if (how === 'stopped') tail.push(fixed('stopped', ErrorCodes.UNAVAILABLE, 'refused'));
  return [...done, ...tail];
}

/** The answer of a turn, with the answers of earlier turns that nobody was there to read put before it. */
export function withNotices(ending: Ending, notices: readonly Notice[], locale: string): Ending {
  if (notices.length === 0) return ending;
  const before = notices.map(({ text }) => `${say('earlier', locale)} ${text}`);
  const response: TurnResponse = { ...ending.response, text: [...before, ending.response.text].filter((text) => text !== '').join('\n\n'), receiptIds: [...new Set([...notices.flatMap(({ receiptIds }) => receiptIds), ...ending.response.receiptIds])] };
  return { response, trace: ending.trace };
}
