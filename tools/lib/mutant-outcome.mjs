import { setTimeout as sleep } from 'node:timers/promises';

/**
 * What a run of the conformance suite on a mutant says about the mutant.
 * passed: it survived. failed: a case saw a wrong result. timed out: a case waited in vain, which
 * load on the machine could also cause. broken: the mutant cannot run. undecided: the database
 * could not be reached, so the run says nothing at all.
 * @typedef {{ outcome: 'passed' | 'failed' | 'timed out' | 'broken' | 'undecided', detail: string }} Verdict
 */

const BROKEN_MUTANT = /syntax error|no such column|does not exist|could not determine|does not match any|no unique or exclusion/i;
const TIMED_OUT = /did not happen in|timed? ?out|took too long|no database connection became free/i;
const UNREACHABLE = /EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|connection to the database was lost|Connection terminated/;

/**
 * Reads what tools/lib/store-mutant-runner.mjs left behind.
 * @param {number | null} code @param {string} output @param {string} errors @returns {Verdict}
 */
export function verdictOf(code, output, errors) {
  if (code === 0) return { outcome: 'passed', detail: '' };
  const line = output.trim().split('\n').at(-1) ?? '';
  if (code !== 1 || !line.startsWith('{')) {
    const detail = errors.trim().split('\n').slice(0, 8).join('\n') || `ended with ${code}`;
    return { outcome: UNREACHABLE.test(errors) ? 'undecided' : 'broken', detail };
  }
  const { case: name, error } = JSON.parse(line);
  if (UNREACHABLE.test(error)) return { outcome: 'undecided', detail: `${name}: ${error}` };
  if (BROKEN_MUTANT.test(error)) return { outcome: 'broken', detail: error };
  return TIMED_OUT.test(error) ? { outcome: 'timed out', detail: `${name}: ${error}` } : { outcome: 'failed', detail: name };
}

/**
 * Repeats a run that said nothing, and only such a run. One that never says anything stays undecided.
 * @param {() => Promise<Verdict>} run @param {(verdict: Verdict) => void} onRepeat @returns {Promise<Verdict>}
 */
export async function untilDecided(run, onRepeat, { tries = 3, pauseMs = 2_000 } = {}) {
  for (let left = tries - 1; ; left -= 1) {
    const verdict = await run();
    if (verdict.outcome !== 'undecided' || left <= 0) return verdict;
    onRepeat(verdict);
    await sleep(pauseMs);
  }
}
