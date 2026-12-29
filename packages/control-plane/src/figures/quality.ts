/** How conversations went, by the day, from the entries the engine writes to the tenant's ledger. No entry is kept here, only counts. */
import type { JsonObject } from '@ameen/kernel';
import type { Trust } from '@ameen/trust';
import type { Counted, Source } from './fold.js';

export const MEASURES = ['answered', 'handedOff', 'asked', 'refused', 'failed', 'heldBack', 'blocked'] as const;
export type Measure = (typeof MEASURES)[number];
export type Counts = Readonly<Record<Measure, number>>;
export type QualityDay = Counts & JsonObject;

/** How a turn ended. A question back to the customer is neither an answer nor a failure. */
const ENDS: ReadonlyMap<string, Measure> = new Map([['answered', 'answered'], ['handed_off', 'handedOff'], ['needs_input', 'asked'], ['needs_confirmation', 'asked'], ['needs_step_up', 'asked'], ['refused', 'refused'], ['failed', 'failed']]);

/** What one entry of the ledger counts as, if anything. */
export function measureOf(type: unknown, data: JsonObject): Measure | undefined {
  switch (type) {
    case 'runtime.turn.completed':
      return ENDS.get(String(data['status']));
    case 'runtime.turn.refused':
      // A message that came again while its turn ran on another node is counted there. One that found its conversation taken got no answer.
      return data['reason'] === 'runs_elsewhere' ? undefined : data['reason'] === 'busy' ? 'failed' : 'refused';
    case 'runtime.turn.failed':
      // The switch was thrown while the turn ran: the customer was told no, and nothing broke.
      return data['reason'] === 'stopped' ? 'refused' : 'failed';
    case 'runtime.answer.rejected':
      return 'heldBack';
    case 'runtime.guard.input':
      // A card number or a password that was taken out of a message is no attack.
      return data['removed'] === undefined ? 'blocked' : undefined;
    default:
      return undefined;
  }
}

export const NOTHING: Counts = Object.freeze({ answered: 0, handedOff: 0, asked: 0, refused: 0, failed: 0, heldBack: 0, blocked: 0 });
export const plus = (a: Counts, b: Counts): Counts => Object.fromEntries(MEASURES.map((one) => [one, a[one] + b[one]])) as unknown as Counts;

interface Entry extends Counted {
  readonly measure: Measure;
}

export function qualitySource(ledger: Pick<Trust['ledger'], 'read'>): Source<Entry, QualityDay> {
  return {
    kind: 'quality',
    async page(scope, after, limit) {
      const { records, bounds } = await ledger.read(scope, { afterSequence: after, limit });
      const entries = records.flatMap(({ kind, sequence, recordedAt, body }): Entry[] => {
        const measure = kind === 'entry' ? measureOf(body['type'], (body['data'] ?? {}) as JsonObject) : undefined;
        return measure === undefined ? [] : [{ sequence, at: recordedAt, measure }];
      });
      return { records: entries, next: records.at(-1)?.sequence ?? after, last: bounds.last };
    },
    add: (day, entries) => entries.reduce<Counts>((sum, { measure }) => ({ ...sum, [measure]: sum[measure] + 1 }), { ...NOTHING, ...day }) as QualityDay,
  };
}
