/** Which requests somebody still waits for. What was kept for one goes when it is over. */
import type { Clock, TenantScope } from '@ameen/kernel';
import type { ChangeRequest } from '@ameen/policy';
import { allOf, type ControlPlaneDeps } from './deps.js';

/** From here on what was kept for a request that was never made, or an application that never ended, is taken to have been cut off. */
export const CUT_OFF_MS = 60 * 60_000;

function isWaiting(change: ChangeRequest, clock: Clock): boolean {
  const before = (time: string | undefined): boolean => clock.now() < Date.parse(time ?? '');
  if (change.status === 'pending') return before(change.expiresAt);
  if (change.status === 'approved') return before(change.applyBy);
  return change.status === 'applying' && clock.now() - Date.parse(change.applyingSince ?? '') < CUT_OFF_MS;
}

export async function waitingChanges({ policy, clock }: Pick<ControlPlaneDeps, 'policy' | 'clock'>, scope: TenantScope): Promise<readonly ChangeRequest[]> {
  const open: ChangeRequest[] = [];
  // One after the other, in the order a request goes through them, so that none is missed on its way.
  for (const status of ['pending', 'approved', 'applying'] as const) open.push(...(await allOf((cursor) => policy.approvals.list(scope, { status, limit: 100, ...(cursor === undefined ? {} : { cursor }) }))));
  return open.filter((change) => isWaiting(change, clock));
}
