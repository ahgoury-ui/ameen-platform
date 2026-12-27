/** The way back of a canary, which nobody has to ask for: first it no longer serves, then a signed report and the ledger say why. */
import { ErrorCodes, isPlatformError, type ActorRef } from '@ameen/kernel';
import { sayRegression, worse } from './measure.js';
import type { ModelReport } from './report.js';
import { ledgerTells, record, reportOn, stamp, type LifecycleDeps } from './trial.js';
import type { ModelEntry, ReportRef } from './types.js';

const LIFECYCLE: ActorRef = Object.freeze({ kind: 'system', id: 'model-lifecycle' });
const TYPE = 'models.rolled_back';

/** The report of a canary that was taken back, put to its entry afterwards. `undefined`: there is none, and that is told. */
async function reportAfter({ options, inventory, shelf }: LifecycleDeps, id: string, report: ModelReport): Promise<ReportRef | undefined> {
  let ref: ReportRef | undefined;
  try {
    const kept = (ref = await shelf.put(report));
    await inventory.change(id, ['rolled_back'], (now) => ({ ...now, reports: [...now.reports, kept] }));
    return kept;
  } catch (error) {
    options.onEvent?.({ type: 'failed', route: report.model.route, error });
    if (ref) await shelf.drop(ref.id).catch(() => undefined);
    return undefined;
  }
}

/** Says why, of an entry that was taken back. Its mark goes last: whatever ends this process before that, the next start finds it. */
async function tell(deps: LifecycleDeps, entry: ModelEntry, all: readonly ModelEntry[], problems: readonly string[]): Promise<void> {
  const { samples, inventory } = deps;
  const { all: every, even } = await samples.read(entry.id);
  const ref = entry.reports.find(({ kind }) => kind === 'canary')
    ?? (await reportAfter(deps, entry.id, { ...reportOn(deps, entry, all), kind: 'canary', passed: false, problems, samples: every, evenly: even, ...(entry.settings ? { settings: entry.settings } : {}) }));
  await record(deps, TYPE, LIFECYCLE, entry, { from: 'canary', to: 'rolled_back', report: ref?.id ?? null, problems: [...problems] });
  await inventory.change(entry.id, ['rolled_back'], ({ untold: _told, ...now }) => now);
}

/** Takes a canary back when its samples say so. */
export async function judge(deps: LifecycleDeps): Promise<void> {
  const { options, inventory, samples } = deps;
  const entries = await inventory.read();
  const entry = entries?.find(({ stage }) => stage === 'canary');
  if (!entries || !entry?.settings) return;
  const found = worse(await samples.read(entry.id), entry.settings.canary);
  if (found.length === 0) return;
  const problems = found.map(sayRegression);
  const reason = `regression in ${found.map(({ measure }) => measure).join(', ')}`;
  // The way back is first and needs neither a key nor the ledger. What says why comes after it, and that it is missing is told.
  try {
    await inventory.change(entry.id, ['canary'], (now) => ({ ...now, stage: 'rolled_back', since: stamp(deps), by: LIFECYCLE, reason, untold: problems }));
  } catch (error) {
    // Another node was first, or a person was. One report of it is enough.
    if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return;
    throw error;
  }
  options.onEvent?.({ type: 'rolled_back', route: entry.route });
  await tell(deps, entry, entries, problems);
}

/**
 * Writes what a process that ended, or could not write, left out of the ledger. When another node
 * is just writing the same, it can stand there twice; it is never missing. A start does not wait
 * for a ledger that is away.
 */
export async function tellLate(deps: LifecycleDeps): Promise<void> {
  const { inventory, options } = deps;
  const all = (await inventory.read()) ?? [];
  for (const entry of all) {
    if (!entry.untold) continue;
    try {
      const told = await ledgerTells(deps, (body) => body.type === TYPE && body.subject === `model:${entry.id}`);
      if (told) await inventory.change(entry.id, ['rolled_back'], ({ untold: _told, ...now }) => now);
      else await tell(deps, entry, all, entry.untold);
    } catch (error) {
      options.onEvent?.({ type: 'failed', route: entry.route, error });
    }
  }
}
