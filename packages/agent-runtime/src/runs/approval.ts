/** A step that waits for a member of staff, and their decision. No answer is never a yes. Decision 0122. */
import { say } from '../messages.js';
import { askYes, askedBy, needsYes } from './action.js';
import type { Move } from './moves.js';
import { spanMs, type Decision, type RunRecord, type StepView } from './types.js';
import { RunFault, stepOf } from './values.js';
import type { Walk } from './walk.js';

/** The decision on the approval the run waits for now, and on no earlier one. */
export const decisionOf = (record: RunRecord): Decision | undefined => record.decisions.find((one) => one.step === record.at && one.taken === record.taken);

export async function atApproval(walk: Walk, step: StepView, text: string): Promise<Move> {
  const { record, now } = walk;
  const covered = stepOf(record.flow, step.covers ?? '');
  if (!covered) throw new RunFault('step_missing');
  if (record.wait?.for === 'approval') {
    const { digest = '', until } = record.wait;
    const decision = decisionOf(record);
    if (decision) return decision.accepted ? { to: 'next', step: step.next, changes: { approved: { step: covered.id, digest } } } : { to: 'next', step: step.onRefused, failed: 'refused', changes: { assent: undefined } };
    if (now < until) return walk.keep(record.wait);
    await walk.audit('runtime.run.approval.expired', { covers: covered.id, digest });
    return { to: 'next', step: step.onExpired, failed: 'expired', changes: { assent: undefined } };
  }
  const asked = askedBy(walk, covered);
  // Nobody approves what the customer has not confirmed.
  if (needsYes(walk, asked, true)) return askYes(walk, asked);
  const until = walk.until(spanMs(step.within ?? ''));
  await walk.audit('runtime.run.approval.asked', { covers: covered.id, action: asked.action.id, version: asked.action.version, digest: asked.digest, until: new Date(until).toISOString() });
  walk.tell({ text: text || say('runStaff', walk.locale, { title: walk.title }) });
  return { to: 'wait', wait: { for: 'approval', covers: covered.id, digest: asked.digest, until, askedAt: new Date(now).toISOString() } };
}
