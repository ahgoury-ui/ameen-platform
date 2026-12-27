/**
 * What the inventory and the signed reports show to somebody who looks into them. Nothing is
 * decided by it. The content of a report is given only while its signature holds and it is about
 * the very entry that names it: what somebody changed in the store is said to be changed, and is
 * not repeated as a finding.
 */
import type { Tenant } from '@ameen/kernel';
import type { Examined } from './examined.js';
import type { ModelReport, Signed } from './report.js';
import { createOutside, type LifecycleDeps } from './trial.js';
import type { ModelEntry, ReportRef } from './types.js';
import { IN_SERVICE } from './view.js';

export interface Evidence {
  readonly ref: ReportRef;
  readonly signed: Signed;
  /** Only while `signed` is `valid`. */
  readonly report?: ModelReport;
  /** Of an offline report: whether it was made with the engine of this node. */
  readonly sameEngine?: boolean;
}
export interface EntryEvidence {
  readonly entry: ModelEntry;
  /** Whether a route of this node leads to this very model, and it answers customers: all, or those of a trial. */
  readonly answers: boolean;
  readonly evidence: readonly Evidence[];
}
export interface Evidences {
  of(entry: ModelEntry): Promise<EntryEvidence>;
  /**
   * The models a tenant's customers are or were answered by, or that were asked beside those: not
   * one that was only named or examined, nor a trial that by its report never reached this tenant.
   * Where the report no longer tells, the model is among them.
   */
  concerning(tenant: Tenant): Promise<readonly EntryEvidence[]>;
}

/** Whether an entry ever met more than the evaluation sets. */
const met = ({ stage, adopted, shadowAt, promotedAt }: ModelEntry): boolean => IN_SERVICE.includes(stage) || adopted === true || shadowAt !== undefined || promotedAt !== undefined;
const servedAll = ({ stage, adopted, promotedAt }: ModelEntry): boolean => IN_SERVICE.includes(stage) || adopted === true || promotedAt !== undefined;

export function createEvidences({ options, shelf, inventory }: LifecycleDeps, examined: Examined): Evidences {
  const outside = createOutside();
  async function look(entry: ModelEntry, ref: ReportRef): Promise<Evidence> {
    const found = await shelf.look(ref.id);
    if (found?.signed !== 'valid') return { ref, signed: found?.signed ?? 'not_valid' };
    const { report } = found;
    if (report.kind !== ref.kind || report.passed !== ref.passed || report.rollout !== entry.id || report.model.fingerprint !== entry.fingerprint) return { ref, signed: 'not_valid' };
    return { ref, signed: 'valid', report, ...(ref.kind === 'offline' ? { sameEngine: report.engine === options.engine } : {}) };
  }
  async function of(entry: ModelEntry): Promise<EntryEvidence> {
    const evidence: Evidence[] = [];
    for (const ref of entry.reports) evidence.push(await look(entry, ref));
    const here = options.routes.some(({ route, fingerprint }) => route === entry.route && fingerprint === entry.fingerprint);
    return { entry, evidence, answers: here && (IN_SERVICE.includes(entry.stage) || entry.stage === 'canary') };
  }
  /** By the names of the packs: of a trial that is over, nobody knows any more which version a tenant had. */
  const reached = (tenant: Tenant, { evidence }: EntryEvidence): boolean => {
    const report = evidence.findLast(({ ref }) => ref.kind === 'offline')?.report;
    const own = options.packsOf(tenant);
    return report === undefined || (own.length > 0 && own.every(({ id }) => report.packs?.some(({ pack, passed }) => passed && pack.id === id)));
  };
  return {
    of: (entry) => outside(() => of(entry)),
    concerning: (tenant) => outside(async () => {
      const found: EntryEvidence[] = [];
      for (const entry of ((await inventory.read()) ?? []).filter(met)) {
        const one = await of(entry);
        if (servedAll(entry)) found.push(one);
        else if (reached(tenant, one)) found.push(entry.stage === 'canary' ? { ...one, answers: one.answers && examined.covers(tenant, await examined.packs(entry)) } : one);
      }
      return found;
    }),
  };
}
