/**
 * The inventory of models and its signed reports for auditors: who decided on each stage, and what
 * was found for each pack and language. It is only read here. The platform's auditor sees all of
 * it; a tenant sees the models its own customers meet or met, with the findings on its own packs,
 * and nothing of other tenants, of other packs or of the people of the operator.
 */
import type { EntryEvidence, Evidence, ModelEntry, PackIdentity, Signed } from '@ameen/evals';
import { currentTenant, type ActorRef } from '@ameen/kernel';
import { createShelf, type LoadedPack } from '@ameen/packs';
import type { ChangeRequest } from '@ameen/policy';
import { allOf, type ControlPlaneDeps } from './deps.js';
import { NONE, PAGE } from './input.js';
import { MODEL_ADVANCE } from './platform/models.js';
import { routes, type Route } from './route.js';

type Models = Pick<ControlPlaneDeps, 'modelLife' | 'policy' | 'packs'>;

/** What was found for one language of one pack. Without a pack: of a report whose content does not count. */
interface Verdict {
  readonly id: string;
  readonly model: string;
  readonly route: string;
  readonly report: string;
  readonly signed: Signed;
  readonly madeAt?: string;
  readonly pack?: string;
  readonly version?: string;
  readonly language?: string;
  /** Of the pack as a whole: it passes in all its languages, or not at all. */
  readonly verdict?: 'passed' | 'not_passed';
  readonly right?: number;
  readonly total?: number;
  /** Names of cases of the pack, which are written for it and come from no customer. */
  readonly failedCases?: readonly string[];
  /** Whether the pack and the engine are the ones that were examined. */
  readonly current?: boolean;
}

function verdictsOf({ entry, evidence }: EntryEvidence, { ref, signed, report, sameEngine }: Evidence, packs: readonly PackIdentity[], own: boolean): readonly Verdict[] {
  const about = { model: entry.model, route: entry.route, report: ref.id, signed };
  if (!report) return [{ id: ref.id, ...about }];
  const seen = (report.packs ?? []).filter(({ pack }) => !own || packs.some(({ id }) => id === pack.id));
  return seen.flatMap(({ pack, passed, sets }): Verdict[] => {
    const finding = { ...about, madeAt: report.madeAt, pack: pack.id, version: pack.version, verdict: passed ? 'passed' : 'not_passed', current: sameEngine === true && evidence.findLast((one) => one.ref.kind === 'offline')?.ref.id === ref.id && packs.some(({ digest }) => digest === pack.digest) } as const;
    const languages = [...new Set(sets.flatMap((set) => Object.keys(set.languages)))].sort();
    if (languages.length === 0) return [{ id: `${ref.id}:${pack.id}`, ...finding }];
    return languages.map((language) => {
      const sums = sets.flatMap((set) => set.languages[language] ?? []);
      return {
        id: `${ref.id}:${pack.id}:${language}`, ...finding, language, right: sums.reduce((sum, { passed: right }) => sum + right, 0), total: sums.reduce((sum, { total }) => sum + total, 0),
        // Those that are not counted are not among them, as they are not among the numbers.
        failedCases: sets.flatMap((set) => set.failed.filter((one) => !one.optional && (one.language ?? language) === language).map(({ id }) => `${set.id}/${id}`)),
      };
    });
  });
}
const offline = (one: EntryEvidence): readonly Evidence[] => one.evidence.filter(({ ref }) => ref.kind === 'offline').reverse();

interface Approval {
  readonly id: string;
  readonly model: string;
  readonly route: string;
  readonly to: string;
  readonly at?: string;
  readonly askedBy: ActorRef;
  readonly approvedBy?: ActorRef;
  readonly carriedOutBy?: ActorRef;
  readonly reason: string;
  readonly report: string;
  /** What is to be said now of the report it was decided on. */
  readonly signed: Signed;
}

/** The stages two people decided on, from the requests themselves. The platform's ledger holds the same, signed. */
async function approvalsOf({ modelLife }: Models, { entry, evidence }: EntryEvidence, changes: readonly ChangeRequest[]): Promise<readonly Approval[]> {
  const found: Approval[] = [];
  for (const { id, payload, maker, decision, appliedAt, appliedBy, reason } of changes.filter(({ subject }) => subject === `model:${entry.id}`)) {
    const report = String(payload['report']);
    const signed = evidence.find(({ ref }) => ref.id === report)?.signed ?? (await modelLife.report(report))?.signed ?? 'not_valid';
    found.push({ id, model: entry.model, route: entry.route, to: String(payload['to']), ...(appliedAt ? { at: appliedAt } : {}), askedBy: maker, ...(decision ? { approvedBy: decision.by } : {}), ...(appliedBy ? { carriedOutBy: appliedBy } : {}), reason, report, signed });
  }
  return found;
}

const identityOf = ({ id, version, signature: { digest } }: LoadedPack): PackIdentity => ({ id, version, digest });
const loaded = ({ packs }: Models): readonly PackIdentity[] => packs.map(identityOf);

/** For the platform's own auditor. */
export function modelEvidenceRoute(deps: Models): Omit<Route, 'level' | 'section'> {
  const { modelLife, policy } = deps;
  return {
    method: 'GET', path: '/platform/models/evidence', permission: ['platform.audit.read'], writes: false, input: PAGE,
    summary: 'For auditors: of each model, newest first, who asked for, approved and carried out each stage, and what its offline reports found for each pack and language, with the cases that failed. A report whose signature does not hold, or cannot be checked now, is named as that and its content is left out.',
    async run({ scope, input }) {
      const { limit, cursor } = input.page();
      const entries = [...(await modelLife.list())].reverse();
      const from = cursor === undefined ? 0 : entries.findIndex(({ id }) => id === cursor) + 1;
      const shown: readonly ModelEntry[] = entries.slice(from, from + Math.min(limit, 20));
      const changes = (await allOf((next) => policy.approvals.list(scope, { status: 'applied', limit: 100, ...(next === undefined ? {} : { cursor: next }) }))).filter(({ kind }) => kind === MODEL_ADVANCE);
      const [verdicts, approvals]: [Verdict[], Approval[]] = [[], []];
      for (const entry of shown) {
        const one = await modelLife.evidence.of(entry);
        for (const evidence of offline(one)) verdicts.push(...verdictsOf(one, evidence, loaded(deps), false));
        approvals.push(...(await approvalsOf(deps, one, changes)));
      }
      const last = shown.at(-1);
      return { verdicts, approvals, ...(last && from + shown.length < entries.length ? { cursor: last.id } : {}) };
    },
  };
}

const MOST_EVALUATIONS = 200;

/** How the packs of a tenant did in the evaluation sets, report after report: what an auditor looks into one by one, as a line over time. */
export function evaluationsRoute(deps: Models): Omit<Route, 'level' | 'section'> {
  return {
    method: 'GET', path: '/quality/evaluations', permission: ['conversations.read', 'audit.read'], writes: false, input: NONE,
    summary: 'What each signed report found for the packs of this tenant, by model and language, newest first: of the models that answer or answered its customers, or were asked beside those that did.',
    async run() {
      const tenant = currentTenant();
      const shelf = createShelf(deps.packs);
      const own = tenant.packIds.flatMap((reference) => ((pack) => (pack ? [identityOf(pack)] : []))(shelf.find(reference)));
      const verdicts = (await deps.modelLife.evidence.concerning(tenant)).flatMap((one) => offline(one).flatMap((evidence) => verdictsOf(one, evidence, own, true)));
      const items = verdicts.map(({ failedCases: _named, right, total, ...rest }) => ({ ...rest, ...(right === undefined || total === undefined ? {} : { right, total, ...(total > 0 ? { share: right / total } : {}) }) }));
      return { items: items.sort((a, b) => (b.madeAt ?? '').localeCompare(a.madeAt ?? '')).slice(0, MOST_EVALUATIONS) };
    },
  };
}

/** The models of the tenant whose flow is running, and what was found of them for its own packs. Nothing of other tenants. */
export async function tenantModels({ modelLife, packs }: Models): Promise<{ readonly models: readonly object[]; readonly verdicts: readonly object[] }> {
  const tenant = currentTenant();
  const shelf = createShelf(packs);
  const own = tenant.packIds.flatMap((reference) => ((pack) => (pack ? [identityOf(pack)] : []))(shelf.find(reference)));
  const concerning = [...(await modelLife.evidence.concerning(tenant))].reverse();
  return {
    models: concerning.map(({ entry: { id, route, provider, model, stage, since, shadowAt, canaryAt, promotedAt }, answers }) => ({
      id, route, provider, model, stage, since, answers, ...Object.fromEntries(Object.entries({ shadowAt, canaryAt, promotedAt }).flatMap(([name, at]) => (at === undefined ? [] : [[name, new Date(at).toISOString()]]))),
    })),
    verdicts: concerning.flatMap((one) => offline(one).slice(0, 1).flatMap((evidence) => verdictsOf(one, evidence, own, true))),
  };
}

/** For whoever checks one tenant. */
export function tenantModelRoutes(deps: Models): readonly Route[] {
  return routes('tenant', 'models', [{
    method: 'GET', path: '/models/evidence', permission: ['audit.read'], writes: false, input: NONE,
    summary: 'For auditors: the models that answer or answered the customers of this tenant, or were asked beside those that did, with the stage of each and what its last signed report found for the packs of this tenant. Two people of the operator decided on each stage; who they are is in the platform\'s own record.',
    run: async ({ scope }) => ({ mayProposeChanges: await deps.modelLife.proposals.offers(scope, currentTenant()), ...(await tenantModels(deps)) }),
  }]);
}
