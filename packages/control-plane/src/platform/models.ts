/**
 * The models of the deployment at the platform's own host: which are in service, which is on its
 * way, on what evidence, and the steps people take. A model is named, examined and taken back by
 * one person; every step towards the customers is decided by two. What a step needs is decided by
 * the lifecycle, when it is asked for and again when it is carried out.
 */
import { standsStill, type ModelEntry, type NextStage } from '@ameen/evals';
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, type JsonObject } from '@ameen/kernel';
import type { ChangeKind } from '@ameen/policy';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, invalid } from '../input.js';
import { only } from '../kinds.js';
import type { Call, Route } from '../route.js';
import type { SeenChange } from '../sections/identity-content.js';

export const MODEL_ADVANCE = 'platform.model.advance';
const STAGES: readonly NextStage[] = ['shadow', 'canary', 'promoted'];

type Models = Pick<ControlPlaneDeps, 'modelLife' | 'examine' | 'policy' | 'trust' | 'clock'>;
interface Wanted {
  readonly id: string;
  readonly to: NextStage;
  readonly report: string;
}

function readWanted(payload: JsonObject): Wanted {
  only(payload, 'id', 'to', 'report');
  const { id, to, report } = payload;
  if (typeof id !== 'string' || typeof report !== 'string' || !(STAGES as readonly unknown[]).includes(to)) throw invalid('this is not a change of this kind');
  return { id, to: to as NextStage, report };
}
const offlineOf = ({ reports }: ModelEntry): string | undefined => reports.findLast(({ kind }) => kind === 'offline')?.id;
const nextOf = ({ stage, replaces }: ModelEntry): NextStage | undefined => (stage === 'checked' ? (replaces === undefined ? 'promoted' : 'shadow') : stage === 'shadow' ? 'canary' : stage === 'canary' ? 'promoted' : undefined);

/** Why this cannot be carried out now. Empty when it can. */
async function against({ modelLife }: Models, { id, to, report }: Wanted): Promise<readonly string[]> {
  const entry = (await modelLife.list()).find((one) => one.id === id);
  if (!entry) return ['there is no such model'];
  return offlineOf(entry) === report ? modelLife.wanting(id, to) : ['its offline report is not the one this was asked on'];
}

/** The next stage of a model. The payload names the offline report it is decided on, so that another report needs another decision. */
export function modelKind(deps: Models): { readonly kind: ChangeKind; readonly look: (payload: JsonObject) => Promise<SeenChange | undefined> } {
  const { modelLife, policy } = deps;
  return {
    kind: {
      kind: MODEL_ADVANCE, proposePermission: 'platform.tenants.manage', approvePermission: 'platform.tenants.manage', breakGlass: false,
      subjectOf: (payload) => `model:${readWanted(payload).id}`,
      async permits(_scope, _who, payload) {
        const problems = await against(deps, readWanted(payload));
        if (problems.length > 0) throw new PlatformError(ErrorCodes.CONFLICT, `control plane: ${problems.join('; ')}`, { details: { problems } });
      },
      async apply(scope, { id: changeId, payload, by }) {
        const { id, to, report } = readWanted(payload);
        const reason = (await policy.approvals.get(scope, changeId))?.reason ?? '';
        await modelLife.advance(id, to, report, { by: actorOf(by), reason });
      },
    },
    async look(payload) {
      const wanted = readWanted(payload);
      const current = (await modelLife.list()).find(({ id }) => id === wanted.id);
      if (!current) return undefined;
      const outdated = (await against(deps, wanted)).length > 0;
      return { current, wanted: { to: wanted.to, report: (await modelLife.report(wanted.report)) ?? null }, ...(outdated ? { outdated: true as const } : {}) };
    },
  };
}

/** One examination at a time in a process, beside the requests: it can take long, and nobody waits for the answer. */
function createExaminations({ modelLife, examine, trust, clock }: Models): (id: string, by: ReturnType<typeof actorOf>, reason: string) => void {
  let running = false;
  return (id, by, reason) => {
    if (running) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: another model is being examined');
    running = true;
    const failed = (error: unknown) => trust.ledger.appendPlatform(platformScope(), { type: 'models.check_failed', actor: by, subject: `model:${id}`, data: { code: isPlatformError(error) ? error.code : 'internal' }, occurredAt: isoTimestamp(clock) });
    void modelLife.check(id, examine, { by, reason }).catch(failed).catch(() => undefined).finally(() => void (running = false));
  };
}

export function modelRoutes(deps: Models): Omit<Route, 'level' | 'section'>[] {
  const { modelLife, policy, clock } = deps;
  const examination = createExaminations(deps);
  const step = ({ by, input }: Call) => ({ by: actorOf(by), reason: input.text('reason') });
  const manage = { method: 'POST', permission: ['platform.tenants.manage'], writes: true } as const;
  const see = { method: 'GET', permission: ['platform.tenants.read', 'platform.audit.read'], writes: false, input: NONE } as const;
  const known = async ({ params }: Call): Promise<ModelEntry> => {
    const entry = (await modelLife.list()).find(({ id }) => id === params['id']);
    if (!entry) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such model');
    return entry;
  };
  return [
    {
      ...see, path: '/platform/models', summary: 'The routes to models of this deployment, and every model that is or was in service or on its way: its stage, its reports, its samples, what its next stage still wants for, and whether a trial has been in the same stage for a week.',
      async run() {
        const items = [];
        for (const entry of await modelLife.list()) {
          const next = nextOf(entry);
          items.push({ ...entry, ...(next ? { next, wanting: await modelLife.wanting(entry.id, next) } : {}), ...(entry.stage === 'shadow' || entry.stage === 'canary' ? { samples: await modelLife.tallies(entry.id), standsStill: standsStill(entry, clock.now()) } : {}), lastReport: entry.reports.at(-1)?.id ?? null });
        }
        return { routes: await modelLife.routes(), items: items.reverse() };
      },
    },
    {
      ...see, path: '/platform/models/reports/:id', summary: 'A signed report on a model as it is stored, and whether its signature holds.',
      async run({ params }) {
        const found = await modelLife.report(params['id'] as string);
        if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such report');
        return found;
      },
    },
    { ...manage, path: '/platform/models', input: { route: 'text', replaces: 'text?', reason: 'reason' }, summary: 'Names a configured route as a new model that is to take the place of one in service. It serves nobody by that.', run: async (call) => ({ model: await modelLife.register(call.input.text('route'), call.input.optionalText('replaces'), step(call)) }) },
    {
      ...manage, path: '/platform/models/:id/check', input: { reason: 'reason' }, summary: 'Examines a model with the evaluation sets of every loaded pack, beside the one in service. It takes a while; the signed report is there when it is done.',
      async run(call) {
        const { id, stage } = await known(call);
        if (stage !== 'registered' && stage !== 'checked') throw new PlatformError(ErrorCodes.CONFLICT, `control plane: this model is ${stage}`);
        examination(id, step(call).by, step(call).reason);
        return { started: true };
      },
    },
    {
      ...manage, path: '/platform/models/:id/advance', input: { to: 'text', reason: 'reason' }, summary: 'Asks for the next stage of a model: shadow, canary or promoted. A second person decides.',
      async run(call) {
        const entry = await known(call);
        const payload = { id: entry.id, to: call.input.text('to'), report: offlineOf(entry) ?? '' };
        return { change: await policy.approvals.submit(call.scope, { kind: MODEL_ADVANCE, payload, reason: call.input.text('reason'), maker: call.by }) };
      },
    },
    { ...manage, path: '/platform/models/:id/take-back', input: { reason: 'reason' }, summary: 'Takes a model out, whatever its stage; the one before it serves again. One person may, because it must not wait.', run: async (call) => ({ model: await modelLife.takeBack((await known(call)).id, step(call)) }) },
  ];
}
