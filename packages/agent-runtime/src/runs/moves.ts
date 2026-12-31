/** What a step comes to, and what the next state of a run is after it. */
import type { ActionDef, AutonomyLevel, JsonObject } from '@ameen/kernel';
import type { Answered } from '../gate.js';
import { BOUNDS, type RunEnd, type RunRecord, type Wait } from './types.js';

/** Fields of a run that change. `undefined` takes one away. */
export type Changes = { readonly [K in keyof RunRecord]?: RunRecord[K] | undefined };

export type Move =
  /** The step is settled, and the run goes on to another. */
  | { readonly to: 'next'; readonly step: string | undefined; readonly failed?: string; readonly changes?: Changes; readonly notKept?: true; /** Of `changes`, what is written where all of it is too large. */ readonly least?: Changes }
  /** The same step once more, with what changed. */
  | { readonly to: 'again'; readonly changes: Changes }
  /** The run waits. `look`: when to look at it before its time is over. */
  | { readonly to: 'wait'; readonly wait: Wait; readonly look?: number; readonly changes?: Changes }
  /** Nothing can be done now. */
  | { readonly to: 'stay'; readonly look: number; readonly changes?: Changes }
  | { readonly to: 'end'; readonly end: RunEnd; readonly reason?: string; readonly queue?: string; readonly changes?: Changes };

/** Something a run has to say to its customer. */
export interface Said {
  /** What is kept with the run until it was said. Empty: it is worth saying only now. */
  readonly text: string;
  /** The pack's own words: they are said beside what is shown of the answer. */
  readonly own?: true;
  readonly handedOff?: true;
  /** The answer of the gateway it is about, for whoever can show more of it. */
  readonly about?: { readonly action: ActionDef; readonly args: JsonObject; readonly level: AutonomyLevel; readonly agentId: string; readonly answer: Answered };
}

export function changed(record: RunRecord, changes: Changes): RunRecord {
  return Object.fromEntries(Object.entries({ ...record, ...changes }).filter(([, value]) => value !== undefined)) as unknown as RunRecord;
}

const OF_THE_STEP = { wait: undefined, sending: undefined, tries: undefined, cut: undefined, returned: undefined } as const;

/** The state after a step that is settled: its outcome and the next step are one write. */
export function nextState(record: RunRecord, move: Extract<Move, { to: 'next' }>, at: string): RunRecord {
  const { at: step } = record;
  // A yes and an approval are for one request of one step. They are used up with it.
  const used = { ...(record.assent?.step === step ? { assent: undefined } : {}), ...(record.approved?.step === step ? { approved: undefined } : {}) };
  return changed(record, { ...OF_THE_STEP, ...used, ...move.changes, waitsFor: 'nobody', at: move.step ?? '', taken: record.taken + 1, history: [...record.history, { step, at, ...(move.failed === undefined ? {} : { failed: move.failed }), ...(move.notKept ? { notKept: true as const } : {}) }] });
}

/** The state of a run that ended: how it was handled stays, and no value does. */
export function endState(record: RunRecord, { end, reason, queue, changes }: Extract<Move, { to: 'end' }>, at: string): RunRecord {
  return changed(record, {
    ...OF_THE_STEP, assent: undefined, approved: undefined, events: [], ...changes, values: {}, waitsFor: 'ended', endedAt: at, history: [...record.history, { step: record.at, at, ...(reason === undefined ? {} : { failed: reason }) }],
    outcome: { end, ...(reason === undefined ? {} : { reason }), ...(queue === undefined ? {} : { queue }) },
  });
}

export const withSaid = (record: RunRecord, lines: readonly Said[]): RunRecord => {
  const texts = lines.map(({ text }) => text).filter((text) => text !== '');
  if (texts.length === 0) return record;
  // What was said last says how it stands: that is what is kept where all of it is too much.
  const said = [...record.said, ...texts].slice(-BOUNDS.said);
  while (said.length > 1 && said.reduce((sum, text) => sum + text.length, 0) > BOUNDS.saidChars) said.shift();
  return { ...record, said };
};
