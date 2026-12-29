/**
 * Findings of one kind and one cause, taken together as a run: what a verifier still states when
 * more is wrong than it lists one by one, and what a recovery accepts then. Other findings may lie
 * between those of a run. A run is tied to every record it was found on, in their order: one
 * record more, one less or one that changed makes it another run, which nobody decided on. A run
 * ends at a recovery, so that what is found later does not change what was accepted. See decision 0059.
 */
import { canonicalJson, type CryptoRegistry, type Digest } from '@ameen/kernel';
import { sameDigest, type AcceptedRun } from './format.js';

/** A run as it is shown to whoever decides: what is wrong, on which records, how often, and the first of it in full. */
export interface FindingRun {
  readonly code: string;
  readonly from: number;
  readonly through: number;
  readonly count: number;
  /** How many of them are not among the findings listed one by one. */
  readonly unlisted: number;
  /** The first finding of the run; the others differ from it only in the record and its times. */
  readonly detail: string;
}

interface Run extends FindingRun {
  readonly group: string;
  readonly found: Digest | null;
}

/** The most runs that are kept: a ledger with more than these has more wrong than can be stated. */
const MAX_RUNS = 200;

/** What makes two findings of one kind the same cause: their text without the record and the times it names. */
export function groupOf(detail: string): string {
  return detail.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>').replace(/\brecords? \d+( to \d+)?/g, 'record <n>');
}

const nameOf = ({ code, from, through, count }: Pick<FindingRun, 'code' | 'from' | 'through' | 'count'>): string => `${code}@${from}-${through}#${count}`;

export class FindingRuns {
  readonly #crypto: CryptoRegistry;
  readonly #runs: Run[] = [];
  readonly #recovered = new Map<string, Digest>();
  /** The run of each kind and cause that findings still join: those since the last recovery. */
  readonly #open = new Map<string, number>();

  constructor(crypto: CryptoRegistry) {
    this.#crypto = crypto;
  }

  /**
   * Takes one finding on a record, with the digest of what it was found on (null where it has
   * none). Returns the run it belongs to, or undefined when no further run can be kept.
   */
  add(code: string, sequence: number, detail: string, found: Digest | null, listed: boolean): number | undefined {
    const group = groupOf(detail);
    const name = `${code}\n${group}`;
    const at = this.#open.get(name);
    const before = at === undefined ? undefined : this.#runs[at];
    const joins = before !== undefined && sequence > before.through;
    if (!joins && this.#runs.length >= MAX_RUNS) return undefined;
    const last = joins ? before : undefined;
    const chained = found === null || (last && last.found === null) ? null : this.#crypto.hash('sha-256', canonicalJson([last?.found?.value ?? null, sequence, found.value]));
    const run: Run = { code, group, detail: last?.detail ?? detail, from: last?.from ?? sequence, through: sequence, count: (last?.count ?? 0) + 1, unlisted: (last?.unlisted ?? 0) + (listed ? 0 : 1), found: chained };
    const index = joins && at !== undefined ? at : this.#runs.length;
    this.#runs[index] = run;
    this.#open.set(name, index);
    return index;
  }

  /** What a valid recovery accepted as runs. What is found behind it is another run, so that what it accepted stays what it was. */
  recover(runs: readonly AcceptedRun[]): void {
    this.#open.clear();
    for (const run of runs) this.#recovered.set(nameOf(run), run.found);
  }

  /** What is left of runs a recovery accepted, as a signed purge states it for the records it did not remove. */
  restate(runs: readonly AcceptedRun[]): void {
    for (const run of runs) this.#recovered.set(nameOf(run), run.found);
  }

  /** The runs that were accepted, by the records they are on. */
  accepted(): Pick<AcceptedRun, 'code' | 'from' | 'through' | 'count'>[] {
    return this.#runs.flatMap(({ code, from, through, count }, index) => (this.isAccepted(index) ? [{ code, from, through, count }] : []));
  }

  /** Whether a recovery accepted this very run: the same findings on the same records as they were then. */
  isAccepted(index: number | undefined): boolean {
    const run = index === undefined ? undefined : this.#runs[index];
    const recovered = run && this.#recovered.get(nameOf(run));
    return !!run && !!run.found && recovered !== undefined && sameDigest(recovered, run.found);
  }

  /** Whether something was found that is not listed one by one, and that no recovery accepted. */
  get overflows(): boolean {
    return this.#runs.some((run, index) => run.unlisted > 0 && !this.isAccepted(index));
  }

  /** Whether findings that are not listed are in a run no recovery can accept, because something it was found on has no digest. */
  get unstatable(): boolean {
    return this.#runs.some((run) => run.unlisted > 0 && run.found === null);
  }

  /** Findings that are in a run nobody accepted and that are not listed one by one. */
  get unlisted(): number {
    return this.#runs.reduce((sum, run, index) => sum + (this.isAccepted(index) ? 0 : run.unlisted), 0);
  }

  /** The runs no recovery accepted, as they are shown. */
  shown(): FindingRun[] {
    return this.#runs.flatMap(({ code, from, through, count, unlisted, detail }, index) => (this.isAccepted(index) ? [] : [{ code, from, through, count, unlisted, detail }]));
  }

  /** Whether a recovery can accept the run: it is tied to what it was found on, and nobody accepted it yet. */
  statable(index: number | undefined): boolean {
    const run = index === undefined ? undefined : this.#runs[index];
    return !!run && run.found !== null && !this.isAccepted(index);
  }

  /** The runs a recovery can accept: those nobody accepted yet, each tied to what it was found on. */
  acceptable(): AcceptedRun[] {
    return this.#runs.flatMap(({ code, from, through, count, found }, index) => (found === null || this.isAccepted(index) ? [] : [{ code, from, through, count, found }]));
  }
}
