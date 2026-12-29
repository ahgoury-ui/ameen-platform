/**
 * Removes the records of turns that are older than the tenant's schedule allows. The id of a turn
 * begins with its time, so the oldest are found by name, and the store is asked only for the
 * stretch of time that has not been looked at. A stream whose events were removed stays listed.
 */
import { ErrorCodes, PlatformError, type EventLog, type Holdings, type KeyValueStore, type RetentionTarget, type TenantScope } from '@ameen/kernel';
import { turnStream } from './journal.js';
import { closeTurn, lastOf, type People } from './people.js';
import { TURN_ID, WINDOW_CHARS, timeText, valueOf } from './turn-list.js';

const NAMESPACE = 'runtime.purge';
const THROUGH = 'transcripts';
const PAGE = 500;

export interface TurnPurgeDeps {
  readonly kv: Pick<KeyValueStore, 'get' | 'set'>;
  readonly events: EventLog;
  readonly holdings: Holdings | undefined;
  readonly people: Pick<People, 'forgetTurn'>;
}

/** The ids that begin with a stretch of time and lie from `from` up to `end`, oldest first, a page at a time. */
async function* idsOf(holdings: Holdings, scope: TenantScope, window: number, from: string, end: string): AsyncGenerator<string> {
  let cursor: string | undefined;
  do {
    const page = await holdings.list(scope, 'events', { prefix: turnStream(`turn_${timeText(window).slice(-WINDOW_CHARS)}`), limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
    for (const name of page.items) {
      const id = name.slice(turnStream('').length);
      if (id >= end) return;
      if (id > from && TURN_ID.test(id)) yield id;
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
}

async function remove({ events, people }: TurnPurgeDeps, scope: TenantScope, turnId: string): Promise<boolean> {
  const { event } = await lastOf(events, scope, turnId);
  const person = event?.data['person'];
  // The index first: should the process stop in between, the next run finds the record and removes both.
  if (typeof person === 'string') await people.forgetTurn(scope, person, turnId);
  return closeTurn(events, scope, turnId);
}

export function transcriptsTarget(deps: TurnPurgeDeps): RetentionTarget {
  const { kv, holdings } = deps;
  return {
    name: 'transcripts',
    async purge(scope, before) {
      const limit = Date.parse(before);
      if (!Number.isFinite(limit)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: the time is not usable');
      if (!holdings) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'runtime: this store does not list what a tenant holds');
      const end = `turn_${timeText(limit)}`;
      const first = (await holdings.list(scope, 'events', { prefix: turnStream('turn_'), limit: 1 })).items[0]?.slice(turnStream('').length);
      if (first === undefined) return 0;
      const through = String((await kv.get(scope, NAMESPACE, THROUGH))?.value ?? '');
      const windowOf = (id: string): number => valueOf(id.slice('turn_'.length, 'turn_'.length + WINDOW_CHARS));
      let removed = 0;
      let at = through;
      for (let window = windowOf(through === '' ? first : through); window <= windowOf(end); window += 1) {
        for await (const turnId of idsOf(holdings, scope, window, through, end)) {
          if (await remove(deps, scope, turnId)) removed += 1;
          at = turnId;
        }
      }
      if (at !== through) await kv.set(scope, NAMESPACE, THROUGH, at);
      return removed;
    },
  };
}
