/** The records of requests the server refuses itself: limited per address, so that a flood of refusals does not become a flood of records. */
import { isoTimestamp, type Clock, type JsonObject, type TenantScope } from '@ameen/kernel';
import type { Recorder } from '@ameen/identity';
import { AddressGate } from './http/limits.js';

export interface Refusals {
  /** Hands over the record of a refusal. `data` holds identifiers and reasons, never what the caller sent as text. */
  note(scope: TenantScope | undefined, type: string, address: string, data: JsonObject): void;
  /** Refusals that got no record because their address had too many. */
  unrecorded(): number;
}

const RECORDS_PER_MINUTE = 20;

export function createRefusals(recorder: Pick<Recorder, 'later'>, clock: Clock): Refusals {
  const gate = new AddressGate({ now: () => clock.now(), perMinute: RECORDS_PER_MINUTE });
  let unrecorded = 0;
  return {
    note(scope, type, address, data) {
      if (gate.hit(`${scope?.tenantId ?? ''}|${address}`).over) unrecorded += 1;
      else recorder.later(scope, type, 'web-request', { ...data, at: isoTimestamp(clock) });
    },
    unrecorded: () => unrecorded,
  };
}
