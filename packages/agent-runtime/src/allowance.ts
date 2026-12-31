/** What a tenant agreed on may be used up: then a new request is turned away in words, before anything of it is begun. */
import { ErrorCodes, publicMessageFor } from '@ameen/kernel';
import { say } from './messages.js';
import { BY_RULES, type Part, type TurnContext } from './types.js';
import { basePart } from './act.js';

const NOWHERE = { text: '', route: { decidedBy: 'none' as const, confidence: 0 }, slots: {}, chosenBy: BY_RULES };
const STEP = 'limit';

/**
 * The refusal of a new request, or nothing. Only a refusal is a step of the turn. So a turn that
 * is taken up again keeps to what was decided: one that was turned away is so once more, and one
 * that had gone on is not stopped in the middle.
 */
export async function turnedAway(ctx: TurnContext): Promise<Part | undefined> {
  const { allowance } = ctx.options;
  if (!allowance || ctx.mayAsk) return undefined;
  const ask = (): Promise<string | null> => allowance(ctx.scope, { channel: ctx.request.channel.kind, newConversation: !ctx.conversing }).then((no) => no?.measure ?? null, () => null);
  const decided = ctx.journal.comes() === STEP;
  const first = decided || ctx.journal.resumed > 0 ? null : await ask();
  const measure = decided || first !== null ? await ctx.journal.step(STEP, async () => first ?? (await ask())) : null;
  if (measure === null) {
    ctx.mayAsk = true;
    return undefined;
  }
  await ctx.audit('runtime.limit.refused', `turn:${ctx.turnId}`, { requestId: ctx.turnId, measure });
  ctx.guard = 'used_up';
  const text = say('usedUp', ctx.locale);
  ctx.fixed.add(text);
  return basePart(NOWHERE, { outcome: 'refused', status: 'refused', text, error: { code: ErrorCodes.BUDGET_EXHAUSTED, message: publicMessageFor(ErrorCodes.BUDGET_EXHAUSTED), retryable: false } });
}
