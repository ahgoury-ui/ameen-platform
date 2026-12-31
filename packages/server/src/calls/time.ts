/**
 * How long a caller was on the line for the assistant, on the ledger: from there the call minutes
 * of a tenant are counted. It is measured by our own clock between what we send and what comes
 * back, and by nothing the provider says about it. Decision 0127.
 */
import { isoTimestamp, type AuditLedgerPort, type Clock, type TenantScope } from '@ameen/kernel';
import { CALL_TIME } from '@ameen/trust';
import { errorFields, type Log } from '../log.js';
import type { Call } from './record.js';

/** No step lasts longer: the longest answer is read out, and a minute of speech is listened to. What is above it was somebody who could not be reached. */
export const MOST_OF_A_STEP_MS = 5 * 60_000;

type Timed = Pick<Call, 'agreed' | 'ended' | 'at' | 'heard' | 'used' | 'timed'>;
export interface CallTime {
  /**
   * Puts on the ledger what a call has come to, and says it for its record. From our script to what
   * the caller brings back is their time; from there to our answer is ours, however long it takes.
   * Nothing is counted before they agreed, and nothing after we ended the call. The entry comes
   * before the step is taken: a server that stops in between leaves an entry that the next one goes
   * on from. When it cannot be written the caller is served, and the next entry has this in it.
   */
  upTo(scope: TenantScope, key: string, call: Timed): Promise<Pick<Call, 'used' | 'timed'>>;
}

export function createCallTime({ ledger, clock, log }: { readonly ledger: Pick<AuditLedgerPort, 'append'>; readonly clock: Clock; readonly log: Log }): CallTime {
  return {
    async upTo(scope, key, { agreed, ended, at, heard, used = 0, timed = 0 }) {
      if (!agreed || ended) return { used, timed };
      const total = used + Math.round(Math.min(Math.max((heard?.at ?? clock.now()) - at, 0), MOST_OF_A_STEP_MS));
      if (total <= timed) return { used: total, timed };
      try {
        await ledger.append(scope, { type: CALL_TIME, actor: { kind: 'system', id: 'server.calls' }, subject: `call:${key}`, data: { call: key, from: timed, ms: total }, occurredAt: isoTimestamp(clock) });
        return { used: total, timed: total };
      } catch (error) {
        log('error', 'call.time.not_recorded', errorFields(error));
        return { used: total, timed };
      }
    },
  };
}
