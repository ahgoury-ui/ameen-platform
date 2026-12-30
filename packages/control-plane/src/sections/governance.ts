/** Rules, limits on models, and changes that wait for a second person, with the way around one in an emergency. */
import { currentTenant, type JsonObject, type TenantScope } from '@ameen/kernel';
import { createShelf } from '@ameen/packs';
import { USAGE_STREAM, type TenantModelSettings } from '@ameen/model-gateway';
import { checkRuleSet, type ChangeRequest, type ChangeStatus } from '@ameen/policy';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { startingRules } from '../connect/starting-rules.js';
import { MODELS_KIND, shortDigest } from '../kinds.js';
import { routes, type Call, type Route, type Section } from '../route.js';
import { createChangeViews, rulesOf, type ChangeViews, type ContentSources } from './change-content.js';
import { changed, notFound } from './identity.js';

const STATUSES: readonly ChangeStatus[] = ['pending', 'approved', 'rejected', 'applying', 'applied', 'failed', 'expired'];

/** A name nobody stored rules under yet: one that is taken would be refused when these are stored. */
async function freeName(ruleSets: ControlPlaneDeps['policy']['ruleSets'], scope: TenantScope, wanted: string): Promise<string> {
  for (let index = 1; index <= 20; index += 1) {
    const name = index === 1 ? wanted : `${wanted}-${index}`;
    if (!(await ruleSets.get(scope, name))) return name;
  }
  return wanted;
}

function policyRoutes(deps: ControlPlaneDeps, { effects }: Pick<ContentSources, 'effects'>): readonly Route[] {
  const { policy: { ruleSets }, packs } = deps;
  return routes('tenant', 'policies', [
    { method: 'GET', path: '/policies', permission: ['policy.read'], writes: false, input: PAGE, summary: 'The stored rule sets, and which one decides.', run: async ({ scope, input }) => ({ ...(await ruleSets.list(scope, input.page())), active: (await ruleSets.active(scope)) ?? null }) },
    {
      method: 'GET', path: '/policy-start', permission: ['policy.read'], writes: false, input: NONE, summary: 'Where a new rule set starts from: the rules in force, or those of all packs of the tenant put together. To be looked at and stored; it decides nothing.',
      async run({ scope }) {
        const active = await ruleSets.active(scope);
        const shelf = createShelf(packs);
        const found = startingRules(active && ((await ruleSets.get(scope, active.version))?.content as JsonObject | undefined), currentTenant().packIds.flatMap((id) => shelf.find(id) ?? []), (value) => shortDigest(deps, value));
        return { ...found, start: { ...found.start, version: await freeName(ruleSets, scope, String(found.start['version'])) } };
      },
    },
    {
      method: 'GET', path: '/policies/:version', permission: ['policy.read'], writes: false, input: NONE, summary: 'One rule set.',
      async run({ scope, params }) {
        const found = await ruleSets.get(scope, params['version'] as string);
        if (!found) throw notFound();
        return { ruleSet: found };
      },
    },
    { method: 'POST', path: '/policies', permission: ['policy.propose'], writes: true, input: { content: 'json' }, summary: 'Checks and stores a rule set. It decides nothing yet.', run: async ({ scope, input, by }) => ({ ruleSet: await ruleSets.store(scope, input.json('content'), by) }) },
    {
      method: 'POST', path: '/policies/check', permission: ['policy.propose'], writes: false, input: { content: 'json' }, summary: 'What is wrong with a rule set, and where. Nothing is kept.',
      run: async ({ input }) => ({ issues: checkRuleSet(input.json('content')) }),
    },
    {
      method: 'POST', path: '/policies/effect', permission: ['policy.propose', 'policy.approve'], writes: true, input: { content: 'json', days: 'integer?' }, summary: 'What a rule set would have done to the requests of the last days, in place of the one in force: counted, with what cannot be told. It is kept for a day and is on record; nothing else is changed.',
      run: async ({ scope, input, by }) => ({ effect: await effects.make(scope, by, input.json('content'), input.optionalInteger('days')) }),
    },
    { method: 'POST', path: '/policies/:version/changes', permission: ['policy.propose'], writes: true, input: { reason: 'reason' }, summary: 'Asks for a stored rule set to decide. A second person decides.', run: async ({ scope, params, input, by }) => ({ change: await ruleSets.requestActivation(scope, { version: params['version'] as string, reason: input.text('reason'), maker: by }) }) },
    { method: 'POST', path: '/policies/:version/first', permission: ['policy.approve'], writes: true, input: NONE, summary: 'Puts the very first rule set of a tenant in force. Refused as soon as there was one.', run: async ({ scope, params, by }) => ({ active: await ruleSets.bootstrap(scope, params['version'] as string, by) }) },
  ]);
}

function modelRoutes({ models, policy, storage }: ControlPlaneDeps): readonly Route[] {
  return [
    ...routes('tenant', 'models', [
      { method: 'GET', path: '/models', permission: ['config.read', 'usage.read'], writes: false, input: NONE, summary: 'Which routes may be used, the budgets, and what was spent.', run: async ({ scope }) => ({ ...(await models.settings.get(scope)), spent: await models.spent(scope) }) },
      {
        method: 'PUT', path: '/models', permission: ['models.manage'], writes: true, input: { settings: 'json', version: 'integer', reason: 'reason' }, summary: 'Sets the tenant\'s limits on models, in place of the version that was seen. What only takes away takes effect at once; anything else waits for a second person.',
        async run({ scope, input, by }) {
          const settings = input.json('settings');
          const { tightens, version } = await models.settings.preview(scope, settings);
          if (version !== input.integer('version')) throw changed();
          if (tightens) return { applied: await models.settings.put(scope, settings as unknown as TenantModelSettings, { by, ifVersion: version }) };
          return { change: await policy.approvals.submit(scope, { kind: MODELS_KIND, payload: { settings, replaces: version }, reason: input.text('reason'), maker: by }) };
        },
      },
    ]),
    ...routes('tenant', 'usage', [
      {
        method: 'GET', path: '/usage', permission: ['usage.read'], writes: false, input: { before: 'integer?', limit: 'integer?' }, summary: 'Calls to models, newest first, with their costs. No text of a call is kept.',
        async run({ scope, input }) {
          const { limit } = input.page();
          const { last, firstRetained } = await storage.events.bounds(scope, USAGE_STREAM);
          const end = Math.min(last, (input.optionalInteger('before') ?? last + 1) - 1);
          const from = Math.max(end - limit, firstRetained - 1);
          const items = end <= from ? [] : await models.usage.read(scope, { afterSequence: from, limit: end - from });
          return { items: [...items].reverse(), spent: await models.spent(scope), ...(from >= firstRetained && items.length > 0 ? { before: from + 1 } : {}) };
        },
      },
    ]),
  ];
}

/** For whoever decides on a change that carries rules: nobody has to copy them out of it. */
function effectRoute({ policy: { approvals } }: ControlPlaneDeps, { effects }: ContentSources, views: ChangeViews): Omit<Route, 'level' | 'section'> {
  return {
    method: 'POST', path: '/changes/:id/effect', permission: ['policy.propose', 'policy.approve'], writes: true, input: { days: 'integer?' }, summary: 'What the rules in a change would have done to the requests of the last days. Asked for before anybody approves it.',
    async run(call) {
      const { scope, by, params, input } = call;
      const change = await approvals.get(scope, params['id'] as string);
      if (!change) throw notFound();
      const wanted = change.status === 'pending' ? rulesOf(await views.content(call, change)) : undefined;
      if (typeof wanted !== 'object' || wanted === null) throw invalid('this change holds no rules that wait for a decision');
      return { effect: await effects.make(scope, by, wanted, input.optionalInteger('days')) };
    },
  };
}

/** The same at both levels: the platform's own changes are kept in its reserved scope. */
export function changeRoutes(deps: ControlPlaneDeps, sources: ContentSources, level: Route['level'], prefix = ''): readonly Route[] {
  const { approvals } = deps.policy;
  const { effects } = sources;
  const rulesKind = deps.policy.ruleSets.changeKind.kind;
  const views = createChangeViews(deps, sources);
  /** What was kept for a request nobody waits for any more goes at once, a bundle or a plan; what is left behind by a failure here goes at the next round of the server's caretaker. */
  const settled = async ({ scope, params }: Call, change: Promise<ChangeRequest>): Promise<{ readonly change: ChangeRequest }> => {
    try {
      return { change: await change };
    } finally {
      if (level === 'platform') await sources.platformKinds.shelf.tidy().catch(() => 0);
      else await approvals.get(scope, params['id'] as string).then((now) => now && sources.connecting.publishing.release(scope, now)).catch(() => undefined);
    }
  };
  const section: Section = level === 'platform' ? 'platform' : 'approvals';
  const see: Route['permission'] = level === 'platform' ? ['platform.tenants.read', 'platform.audit.read'] : ['config.read', 'policy.read', 'identity.read', 'audit.read'];
  const decide: Route['permission'] = level === 'platform' ? ['platform.tenants.manage'] : ['config.approve', 'policy.approve', 'identity.manage', 'privacy.manage'];
  const carryOut: Route['permission'] = level === 'platform' ? ['platform.tenants.manage'] : ['config.propose', 'policy.propose', 'identity.manage', 'tenant.manage', 'models.manage', 'privacy.manage'];
  return routes(level, section, [
    {
      method: 'GET', path: `${prefix}/changes`, permission: see, writes: false, input: { ...PAGE, status: 'text?' }, summary: 'Changes that wait for a second person, and what became of earlier ones.',
      async run(call) {
        const { scope, input } = call;
        const status = input.optionalText('status');
        if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) throw invalid('there is no such status');
        const page = await approvals.list(scope, { ...input.page(), ...(status === undefined ? {} : { status: status as ChangeStatus }) });
        return { ...page, items: page.items.map((change) => views.of(call, change)) };
      },
    },
    {
      method: 'GET', path: `${prefix}/changes/:id`, permission: see, writes: false, input: NONE, summary: 'One change, with what it would put in force and what is in force now, for whoever may read that by itself.',
      async run(call) {
        const change = await approvals.get(call.scope, call.params['id'] as string);
        if (!change) throw notFound();
        const content = await views.content(call, change);
        const carriesRules = change.kind === rulesKind || (content !== undefined && 'parts' in content);
        const effect = carriesRules ? await effects.of(call.scope, change, rulesOf(content)) : undefined;
        return { change: views.of(call, change), ...(content === undefined ? {} : { content }), ...(effect === undefined ? {} : { effect }) };
      },
    },
    // The operator's own changes carry no rules of its own.
    ...(level === 'platform' ? [] : [effectRoute(deps, sources, views)]),
    {
      method: 'POST', path: `${prefix}/changes/:id/decision`, permission: decide, writes: true, input: { approve: 'flag', note: 'text?' }, summary: 'Approves or rejects a change. Never by whoever asked for it, and only with the permission its kind needs.',
      run: (call) => settled(call, approvals.decide(call.scope, call.params['id'] as string, { checker: call.by, approve: call.input.flag('approve'), ...(call.input.has('note') ? { note: call.input.text('note') } : {}) })),
    },
    { method: 'POST', path: `${prefix}/changes/:id/apply`, permission: carryOut, writes: true, input: NONE, summary: 'Carries out an approved change, once, if what it was approved over still holds.', run: (call) => settled(call, approvals.apply(call.scope, call.params['id'] as string, { by: call.by })) },
  ]);
}

function breakGlassRoutes({ policy: { breakGlass } }: ControlPlaneDeps): readonly Route[] {
  const id = ({ params }: Call): string => params['id'] as string;
  return routes('tenant', 'break-glass', [
    {
      method: 'GET', path: '/break-glass', permission: ['audit.read', 'break_glass.use', 'break_glass.review'], writes: false, input: { ...PAGE, review: 'text?' }, summary: 'Emergency grants, and with review=due those whose use nobody has looked at yet.',
      async run({ scope, input }) {
        const review = input.optionalText('review');
        if (review !== undefined && review !== 'due' && review !== 'done') throw invalid('review is due or done');
        return breakGlass.list(scope, { ...input.page(), ...(review === undefined ? {} : { review }) });
      },
    },
    {
      method: 'POST', path: '/break-glass', permission: ['break_glass.use'], writes: true, input: { kind: 'text', subject: 'text?', reason: 'reason', minutes: 'integer?' }, summary: 'Opens an emergency grant for one kind of change.',
      run: async ({ scope, input, by }) => ({ grant: await breakGlass.open(scope, { principal: by, kind: input.text('kind'), reason: input.text('reason'), ...(input.has('subject') ? { subject: input.text('subject') } : {}), ...(input.has('minutes') ? { expiresInMs: input.integer('minutes') * 60_000 } : {}) }) }),
    },
    { method: 'POST', path: '/break-glass/:id/use', permission: ['break_glass.use'], writes: true, input: { changeId: 'text' }, summary: 'Uses a grant in place of the second person, for the holder\'s own change.', run: async (call) => ({ change: await breakGlass.use(call.scope, id(call), { principal: call.by, changeId: call.input.text('changeId') }) }) },
    { method: 'POST', path: '/break-glass/:id/close', permission: ['break_glass.use'], writes: true, input: NONE, summary: 'Ends a grant.', run: async (call) => ({ grant: await breakGlass.close(call.scope, id(call), call.by) }) },
    { method: 'POST', path: '/break-glass/:id/review', permission: ['break_glass.review'], writes: true, input: { justified: 'flag', note: 'reason' }, summary: 'Says afterwards whether an emergency use was justified. Never by whoever used it.', run: async (call) => ({ grant: await breakGlass.review(call.scope, id(call), { principal: call.by, justified: call.input.flag('justified'), note: call.input.text('note') }) }) },
  ]);
}

export const governanceRoutes = (deps: ControlPlaneDeps, sources: ContentSources): readonly Route[] => [...policyRoutes(deps, sources), ...modelRoutes(deps), ...changeRoutes(deps, sources, 'tenant'), ...breakGlassRoutes(deps)];
