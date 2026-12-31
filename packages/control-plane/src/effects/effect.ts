/** What a change of rules would have done to the requests of the past, counted. Decision 0121. */
import type { ActorRef } from '@ameen/kernel';
import { createTrial, type Answer, type PastRequest, type TrialOptions, type Verdict } from '@ameen/policy';
import type { Cut } from './history.js';

export interface VersionRef {
  readonly version: string;
  readonly digest: string;
}
export type Unknown = Extract<Verdict, { told: 'unknown' }>['because'];

export interface Group {
  readonly before: Answer;
  readonly after: Answer;
  readonly count: number;
}

export interface Sample {
  readonly receipt: string;
  readonly at: string;
  readonly action: string;
  readonly before?: Answer;
  readonly after?: Answer;
  readonly because?: Unknown;
}

export interface Effect {
  readonly proposed: VersionRef;
  readonly active: VersionRef;
  readonly madeAt: string;
  readonly madeBy: ActorRef;
  /** What was looked at. `cut` says why it is less than what was asked for. */
  readonly period: { readonly days: number; readonly from: string; readonly to: string; readonly cut?: Cut };
  /** Whether an approval may rest on it: it covers the usual period, or all that there is of it. A shorter one is only a look. */
  readonly forApproval: boolean;
  /** All that policy decided in that time, whatever could be told of them. */
  readonly requests: number;
  readonly unknown: { readonly total: number; readonly facts: number; readonly argument: number; readonly limit: number; /** What the rules read and nobody kept. */ readonly fields: readonly string[] };
  readonly different: { readonly total: number; /** The largest first. */ readonly groups: readonly Group[]; readonly furtherGroups: number };
  readonly same: number;
  /** Read, and not looked at, because the time was over. */
  readonly notLooked: number;
  readonly samples: readonly Sample[];
}

const MOST_GROUPS = 50;
const MOST_FIELDS = 50;
const MOST_NAMED = 5;
const SAMPLES: Readonly<Record<'different' | 'unknown', number>> = { different: 20, unknown: 5 };
/** How long the replay goes on before others have their turn. */
const SLICE_MS = 20;

const brief = ({ by, ...answer }: Answer): Answer => ({ ...answer, by: by.slice(0, MOST_NAMED) });

export interface Counting {
  readonly unknown: Effect['unknown'];
  readonly different: Effect['different'];
  readonly same: number;
  readonly notLooked: number;
  readonly requests: number;
  readonly samples: readonly Sample[];
}

/** Sums up verdicts. */
function tally() {
  const unknown = { facts: 0, argument: 0, limit: 0 };
  const fields = new Set<string>();
  const groups = new Map<string, { before: Answer; after: Answer; count: number }>();
  const samples: Record<'different' | 'unknown', Sample[]> = { different: [], unknown: [] };
  let [same, different] = [0, 0];
  const sample = (kind: keyof typeof samples, { id, at, action }: PastRequest, more: Partial<Sample>): void => {
    // The newest are the ones somebody still remembers.
    samples[kind].push({ receipt: id, at: new Date(at).toISOString(), action: action.id, ...more });
    if (samples[kind].length > SAMPLES[kind]) samples[kind].shift();
  };
  return {
    add(request: PastRequest, verdict: Verdict): void {
      if (verdict.told === 'same') return void (same += 1);
      if (verdict.told === 'unknown') {
        unknown[verdict.because] += 1;
        for (const field of verdict.fields) if (fields.size < MOST_FIELDS) fields.add(field);
        return sample('unknown', request, { because: verdict.because });
      }
      different += 1;
      const [before, after] = [brief(verdict.before), brief(verdict.after)];
      const key = JSON.stringify([before, after]);
      const group = groups.get(key) ?? { before, after, count: 0 };
      group.count += 1;
      groups.set(key, group);
      sample('different', request, { before, after });
    },
    done(requests: number): Counting {
      const largest = [...groups.values()].sort((one, other) => other.count - one.count);
      const total = unknown.facts + unknown.argument + unknown.limit;
      return {
        requests, same, notLooked: requests - same - different - total, unknown: { total, ...unknown, fields: [...fields].sort() },
        different: { total: different, groups: largest.slice(0, MOST_GROUPS), furtherGroups: Math.max(0, largest.length - MOST_GROUPS) },
        samples: [...samples.different.reverse(), ...samples.unknown.reverse()],
      };
    },
  };
}

/** Runs the trial over what was read. It gives way to other work between slices, and stops when its time is over. */
export async function count(options: TrialOptions, { requests, from }: { readonly requests: readonly PastRequest[]; readonly from: number }, over: () => boolean): Promise<Counting> {
  const trial = await createTrial(options);
  const sums = tally();
  let slice = performance.now();
  for (const request of requests) {
    if (performance.now() - slice > SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      if (over()) break;
      slice = performance.now();
    }
    const verdict = trial.next(request);
    if (request.at >= from) sums.add(request, verdict);
  }
  return sums.done(requests.filter(({ at }) => at >= from).length);
}
