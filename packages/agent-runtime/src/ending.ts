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
import { BY_RULES, type Part, type Pending, type TurnContext } from './types.js';

const NOWHERE = { text: '', route: { decidedBy: 'none' as const, confidence: 0 }, slots: {}, chosenBy: BY_RULES };

/** Steps that change a case: of one without an answer it is not known what it did. */
export const CASE_STEPS: readonly string[] = ['case', 'person', 'leave'];

/**
 * Closes at the action gateway a confirmation that nobody will answer, with a no. The session no
 * longer holds it either way, so the runtime never answers it; this makes the gateway forget it too.
 */
export async function closeAtGateway(ctx: TurnContext, pending: Pending | undefined): Promise<void> {
  const action = pending ? ctx.view.actions.get(pending.action) : undefined;
  if (pending && action) await closing(ctx, { token: pending.token, ...(pending.key === undefined ? {} : { key: pending.key }), action, level: pending.level, chosenBy: pending.chosenBy });
}

/**
 * The parts of a turn as they are said when its reply did not reach the customer the ordinary
 * way: a question or a confirmation it ends in was never seen, so it is not shown as if it could
 * still be answered. In its place stands that the request was interrupted, once, and that the
 * customer may ask again.
 */
export function unseenParts(ctx: TurnContext, parts: readonly Part[]): Part[] {
  const interrupted = { code: ErrorCodes.UNAVAILABLE, message: publicMessageFor(ErrorCodes.UNAVAILABLE), retryable: true };
  const kept = parts.filter(({ outcome }) => outcome !== 'queued');
  let said = false;
  return kept.flatMap((part): Part[] => {
    if (part.outcome !== 'asked' && part.outcome !== 'confirmation') return [part];
    if (said) return [];
    said = true;
    const { confirmation: _unseen, askedSlot: _unasked, ...rest } = part;
    // After something that was carried out, only the rest is said to have changed nothing.
    return [{ ...rest, outcome: 'failed', status: 'failed', text: say(kept.some((one) => one.acted === true) ? 'interruptedRest' : 'interrupted', ctx.locale), ui: [], error: interrupted }];
  });
}

/** The parts of a turn that was taken up again: nothing of it is left open, here or at the gateway. */
export async function withoutUnseen(ctx: TurnContext, parts: readonly Part[]): Promise<Part[]> {
  await closeAtGateway(ctx, ctx.dialogue.pending);
  return unseenParts(ctx, parts);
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
  const open = ctx.journal.steps().some(({ kind, answered }) => !answered && (kind === 'action.write' || kind === 'action.confirm' || CASE_STEPS.includes(kind) || (kind === 'run' && (ctx.journal.resumed > 0 || ctx.runs?.wrote === true))));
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

/** An answer with where the case of the customer stands, at its end. */
export const withStanding = (response: TurnResponse, text: string | undefined): TurnResponse => (text === undefined ? response : { ...response, text: [response.text, text].filter((part) => part !== '').join('\n\n') });

/** An answer as it goes on record. The same message with the same key gets it again from then on, so it no longer says that asking again would help. */
export const onRecord = (response: TurnResponse): TurnResponse => (response.error?.retryable ? { ...response, error: { ...response.error, retryable: false } } : response);
