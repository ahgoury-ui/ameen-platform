/** Nothing that runs for a trial reaches another system, whatever its data say: every address is refused for the id of one. */
import type { Outbound } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, isTrialId } from '@ameen/kernel';

function mustNotBeTrial(tenantId: string): void {
  if (isTrialId(tenantId)) throw new PlatformError(ErrorCodes.FORBIDDEN, 'outbound: a trial reaches no other system', { details: { reason: 'trial' } });
}

/** Both ways to an address that may be used: one for the web and one for everything else. */
export const closedToTrials = (outbound: Outbound): Outbound => Object.freeze({
  async check(tenantId, url) {
    mustNotBeTrial(tenantId);
    return outbound.check(tenantId, url);
  },
  async checkHost(tenantId, ...rest) {
    mustNotBeTrial(tenantId);
    return outbound.checkHost(tenantId, ...rest);
  },
  send: (pinned, request) => outbound.send(pinned, request),
} satisfies Outbound);
