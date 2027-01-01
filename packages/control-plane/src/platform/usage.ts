/** What the operator sees of the usage of every tenant, the plans, who has which, and the invoices. */
import { ErrorCodes, PlatformError, platformScope, type JsonObject } from '@ameen/kernel';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { readPlan } from '../metering/plans.js';
import type { TenantUsage } from '../metering/usage.js';
import type { Call, Route } from '../route.js';
import { PLAN_KIND, TENANT_PLAN, checkAssigned, type Catalogue } from './plans.js';
import type { Tenants } from './tenants.js';

type Routes = Omit<Route, 'level' | 'section'>[];
const see = { method: 'GET', permission: ['platform.tenants.read'], writes: false } as const;
const manage = { method: 'POST', permission: ['platform.tenants.manage'], writes: true } as const;
const idOf = ({ params }: Call): string => params['id'] as string;

function planRoutes({ policy, metering }: ControlPlaneDeps, tenants: Tenants, catalogue: Catalogue): Routes {
  const submit = async ({ scope, by, input }: Call, kind: string, payload: JsonObject): Promise<object> => ({ change: await policy.approvals.submit(scope, { kind, payload, reason: input.text('reason'), maker: by }) });
  return [
    { ...see, path: '/platform/plans', input: NONE, summary: 'Every version of every plan, newest first.', run: async () => ({ items: await catalogue.list() }) },
    {
      ...manage, path: '/platform/plans', input: { plan: 'json', reason: 'reason' }, summary: 'Asks for a new plan, or a new version of one. A version never changes, and a tenant keeps the one it was given. A second person decides.',
      async run(call) {
        const plan = readPlan(call.input.json('plan'));
        return submit(call, PLAN_KIND, { plan: plan as unknown as JsonObject, version: ((await catalogue.newest(plan.id))?.version ?? 0) + 1 });
      },
    },
    {
      ...manage, path: '/platform/tenants/:id/plan', input: { plan: 'text?', version: 'integer?', from: 'text', account: 'text?', reason: 'reason' }, summary: 'Asks to give a tenant a version of a plan from a month on, or, without a plan, to take it off. Its use is counted either way. A second person decides.',
      async run(call) {
        const { input } = call;
        const { tenant } = await tenants.decidedOn(idOf(call));
        const [id, version] = [input.optionalText('plan'), input.optionalInteger('version')];
        if ((id === undefined) !== (version === undefined)) throw invalid('a plan is named by its id and its version');
        if (id !== undefined && !(await catalogue.get(id, version as number))) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such version of a plan');
        const { state } = await tenants.inside(tenant, (scope) => metering.meter.refresh(scope));
        const wanted = checkAssigned({ plan: id === undefined ? null : { id, version: version as number }, from: input.text('from'), account: input.optionalText('account') ?? null, over: state.planAt });
        return submit(call, TENANT_PLAN, { tenantId: tenant.id, madeAt: tenant.createdAt, ...(wanted as unknown as JsonObject) });
      },
    },
  ];
}

export function usageRoutes(deps: ControlPlaneDeps, tenants: Tenants, catalogue: Catalogue, usage: TenantUsage): Routes {
  const { platform, reservedScope } = deps;
  const { invoices } = usage;
  return [
    {
      ...see, path: '/platform/usage', input: PAGE, summary: 'What each tenant used in the month that runs, its plan, how near its limits are, and what its calls to models cost the operator in the last closed month. It is as old as the last count, a few minutes. `time`: the time by which months are closed, and a clock that was not believed.',
      async run({ input }) {
        const page = await platform.tenants.list(platformScope(), input.page());
        const own = reservedScope(platformScope()).tenantId;
        const items: JsonObject[] = [];
        for (const tenant of page.items) if (tenant.id !== own) items.push(await usage.overview(tenant));
        return { items, time: await deps.metering.time.view(), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
      },
    },
    {
      ...manage, path: '/platform/usage/time', input: { today: 'text', reason: 'reason' }, summary: 'Says which day it is, when the clock of a server was not believed. Taken only when the server that is asked says the same. One person may; it is on record with the reason.',
      async run({ by, input }) {
        await deps.metering.time.confirm(input.text('today'), actorOf(by), input.text('reason'));
        return { time: await deps.metering.time.view() };
      },
    },
    ...planRoutes(deps, tenants, catalogue),
    { ...see, path: '/platform/invoices', input: PAGE, summary: 'The invoices of every tenant, also of one that was erased, newest period first, and how each stands.', run: async ({ input }) => invoices.list(input.page()) },
    { ...see, path: '/platform/invoices/:id', input: NONE, summary: 'One invoice as a document: customer, lines, total, the figures it was made of and the signed record they are in.', run: async (call) => ({ invoice: await invoices.get(idOf(call)) }) },
    { ...manage, path: '/platform/invoices/:id/outcome', input: { outcome: 'text', reason: 'reason' }, summary: 'What became of an invoice that a person sent: accepted, paid, refused or not_known. One person may; it is on record with the reason.', run: async (call) => ({ invoice: await invoices.say(idOf(call), call.input.text('outcome'), actorOf(call.by), call.input.text('reason')) }) },
  ];
}
