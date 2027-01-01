/** What the operator's people do at the platform's own host. */
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE } from '@ameen/identity';
import { ErrorCodes, PlatformError, platformScope, type JsonObject } from '@ameen/kernel';
import type { ChangeRequest } from '@ameen/policy';
import type { LedgerDamage } from '@ameen/trust';
import type { Bundles } from '../bundle/import.js';
import { BundleRefused } from '../bundle/format.js';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { packFit } from '../pack-fit.js';
import { routes, type Call, type Route } from '../route.js';
import { ledgerPage } from '../sections/audit.js';
import type { ContentSources } from '../sections/change-content.js';
import { changeRoutes } from '../sections/governance.js';
import { modeOf, whoAmI } from '../sections/tenant.js';
import { LEDGER_RECOVER, TENANT_ERASE, TENANT_IDENTITY, TENANT_RESTORE, type PlatformKinds } from './kinds.js';
import { modelEvidenceRoute } from '../model-evidence.js';
import { modelRoutes } from './models.js';
import type { TenantUsage } from '../metering/usage.js';
import { notOfTrial, type Tenants } from './tenants.js';
import { trialRoutes } from '../trials/routes.js';
import type { TrialsAnd } from '../trials/index.js';
import type { Opening } from '../trials/opening.js';
import { usageRoutes } from './usage.js';

const idOf = ({ params }: Call): string => params['id'] as string;

function tenantRecordRoutes({ platform, trust, reservedScope }: ControlPlaneDeps, tenants: Tenants): Omit<Route, 'level' | 'section'>[] {
  return [
    {
      method: 'GET', path: '/platform/tenants', permission: ['platform.tenants.read'], writes: false, input: PAGE, summary: 'The tenants of this deployment.',
      async run({ input }) {
        const page = await platform.tenants.list(platformScope(), input.page());
        return { ...page, items: page.items.filter(({ id }) => id !== reservedScope(platformScope()).tenantId) };
      },
    },
    { method: 'GET', path: '/platform/tenants/:id', permission: ['platform.tenants.read'], writes: false, input: NONE, summary: 'One tenant, with the version a change must name.', run: async (call) => tenants.known(idOf(call)) },
    { method: 'PUT', path: '/platform/tenants/:id', permission: ['platform.tenants.manage'], writes: true, input: { tenant: 'json', version: 'integer' }, summary: 'Makes a tenant or changes its record: name, state, residency, languages, packs and their versions.', run: async (call) => tenants.put(idOf(call), call.input.json('tenant'), call.input.integer('version'), call.by) },
    {
      method: 'GET', path: '/platform/tenants/:id/ledger', permission: ['platform.audit.read'], writes: false, input: NONE, summary: 'Whether the ledger of a tenant is whole, and what is wrong with it when it is not.',
      async run(call) {
        const { tenant } = await tenants.known(idOf(call));
        const damage: LedgerDamage = await tenants.inside(tenant, (scope) => trust.ledger.damage(scope));
        return { damage };
      },
    },
  ];
}

function requestRoutes(deps: ControlPlaneDeps, tenants: Tenants, bundles: Bundles, { shelf }: PlatformKinds): Omit<Route, 'level' | 'section'>[] {
  const { policy, identity, trust } = deps;
  const submit = async ({ scope, by, input }: Call, kind: string, payload: JsonObject): Promise<{ readonly change: ChangeRequest }> => ({ change: await policy.approvals.submit(scope, { kind, payload, reason: input.text('reason'), maker: by }) });
  const ask = { method: 'POST', permission: ['platform.tenants.manage'], writes: true } as const;
  return [
    {
      ...ask, path: '/platform/tenants/:id/identity', input: { change: 'text', host: 'text?', config: 'json?', issuer: 'text?', reason: 'reason' }, summary: 'Asks to assign or release a host name, or to set or remove a token issuer, for a tenant that has nobody yet who could. A second person decides.',
      async run(call) {
        const { tenant } = await tenants.decidedOn(idOf(call));
        const { input } = call;
        const wanted = input.text('change');
        const about = (change: string, content: JsonObject): Promise<object> => submit(call, TENANT_IDENTITY, { tenantId: tenant.id, madeAt: tenant.createdAt, change, content });
        const host = (action: 'assign' | 'unbind'): Promise<JsonObject> => tenants.inside(tenant, (scope) => identity.changes.host(scope, { action, host: input.text('host') }));
        if (wanted === 'assign-host' && input.has('host')) return about(HOST_ASSIGN, await host('assign'));
        if (wanted === 'release-host' && input.has('host')) return about(HOST_CHANGE, await host('unbind'));
        if (wanted === 'set-issuer' && input.has('config')) return about(ISSUER_CHANGE, await tenants.inside(tenant, (scope) => identity.changes.issuer(scope, { config: input.json('config') })));
        if (wanted === 'remove-issuer' && input.has('issuer')) return about(ISSUER_CHANGE, await tenants.inside(tenant, (scope) => identity.changes.issuer(scope, { remove: input.text('issuer') })));
        throw invalid('the change is assign-host or release-host with a host, set-issuer with a config, or remove-issuer with an issuer');
      },
    },
    {
      ...ask, path: '/platform/tenants/:id/export', input: NONE, summary: 'The configuration of a tenant as a signed bundle, such as before it is erased.',
      async run(call) {
        const { tenant } = await tenants.known(idOf(call));
        const bundle = await tenants.inside(tenant, (scope) => bundles.export(scope, tenants.actingIn(call.by, tenant)));
        await tenants.record('platform.tenant.exported', call.by, `tenant:${tenant.id}`, { bundle: bundle.manifest.content });
        return { bundle };
      },
    },
    { ...ask, path: '/platform/tenants/:id/erase', input: { version: 'integer', reason: 'reason' }, summary: 'Asks to erase a suspended tenant with everything it holds. A second person decides.', run: async (call) => submit(call, TENANT_ERASE, await tenants.decidedOn(idOf(call)).then(({ tenant }) => ({ tenantId: tenant.id, madeAt: tenant.createdAt, version: call.input.integer('version') }))) },
    {
      ...ask, path: '/platform/tenants/:id/restore', large: true, input: { bundle: 'json', reason: 'reason' }, summary: 'Asks to make a tenant again from a bundle, into an empty place. A second person decides, and putting it into service is a step of its own.',
      async run(call) {
        const tenantId = tenants.checkId(idOf(call));
        notOfTrial(tenantId);
        const digest = await shelf.take(tenantId, call.input.json('bundle')).catch(async (error: unknown) => {
          if (error instanceof PlatformError) await tenants.record('platform.bundle.refused', call.by, `tenant:${tenantId}`, { reason: error instanceof BundleRefused ? error.reason : 'not_a_bundle' });
          throw error;
        });
        const asked = await submit(call, TENANT_RESTORE, { tenantId, bundle: digest, over: await tenants.placeOf(tenantId) }).catch(async (error: unknown) => {
          await shelf.drop(tenantId, digest).catch(() => undefined);
          throw error;
        });
        await shelf.keepFor(tenantId, digest, asked.change.id);
        return asked;
      },
    },
    {
      ...ask, path: '/platform/tenants/:id/ledger/recovery', input: { state: 'json', reason: 'reason' }, summary: 'Asks to let a damaged ledger go on, with the damage written into it for good. A second person decides.',
      async run(call) {
        const { tenant } = await tenants.decidedOn(idOf(call));
        const { damaged } = await tenants.inside(tenant, (scope) => trust.ledger.damage(scope));
        if (!damaged) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this ledger is not damaged');
        return submit(call, LEDGER_RECOVER, { tenantId: tenant.id, madeAt: tenant.createdAt, state: call.input.json('state') });
      },
    },
  ];
}

function deploymentRoutes(deps: ControlPlaneDeps, tenants: Tenants): Omit<Route, 'level' | 'section'>[] {
  const { platform, packs, overlays, mode, trust, reservedScope } = deps;
  return [
    {
      method: 'GET', path: '/platform/releases', permission: ['platform.tenants.read'], writes: false, input: PAGE, summary: 'The loaded versions of every pack, and for each tenant whether each version of its packs could be served to it, before one is rolled out.',
      async run({ input }) {
        const page = await platform.tenants.list(platformScope(), input.page());
        const items: JsonObject[] = [];
        for (const tenant of page.items.filter(({ id }) => id !== reservedScope(platformScope()).tenantId)) {
          const fit = await tenants.inside(tenant, async (scope) => ({ ...(await packFit(deps, scope, tenant.packIds)), overlays: (await Promise.all([...new Set(packs.map(({ id }) => id))].map((id) => overlays.fit(scope, id)))).filter((one) => one !== undefined) }));
          items.push({ tenantId: tenant.id, status: tenant.status, packIds: [...tenant.packIds], ...(JSON.parse(JSON.stringify(fit)) as JsonObject) });
        }
        return { packs: packs.map(({ id, version, signature }) => ({ id, version, digest: signature.digest })), items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
      },
    },
    { method: 'GET', path: '/platform/switches', permission: ['platform.tenants.read', 'platform.switches.set'], writes: false, input: NONE, summary: 'The mode of the whole deployment.', run: async () => ({ mode: await mode.refresh() }) },
    {
      method: 'PUT', path: '/platform/switches', permission: ['platform.switches.set'], writes: true, input: { mode: 'text', reason: 'reason' }, summary: 'Sets the kill switch of the whole deployment. One person may, because it must not wait.',
      async run({ input, by }) {
        await mode.set({ mode: modeOf(input.text('mode')), by: actorOf(by), reason: input.text('reason') });
        return { mode: await mode.refresh() };
      },
    },
    { method: 'GET', path: '/platform/audit', permission: ['platform.audit.read'], writes: false, input: { before: 'integer?', limit: 'integer?' }, summary: 'The platform\'s own ledger, newest first.', run: async ({ input }) => ledgerPage(deps, platformScope(), input) },
    { method: 'POST', path: '/platform/audit/verify', permission: ['platform.audit.read'], writes: false, input: NONE, summary: 'Checks the platform\'s own ledger as it is stored.', run: async () => ({ verification: await trust.ledger.verify(platformScope()) }) },
  ];
}

export function platformRoutes(deps: ControlPlaneDeps, sources: ContentSources & { readonly tenants: Tenants; readonly usage: TenantUsage; readonly trials: TrialsAnd; readonly opening: Opening }): readonly Route[] {
  const { tenants, bundles, platformKinds: kinds, usage } = sources;
  return [
    ...routes('platform', 'session', [{ method: 'GET', path: '/platform/me', permission: 'signed-in', writes: false, input: NONE, summary: 'Who is signed in to the platform\'s own console, and what they may do.', run: async (call) => whoAmI(call) }]),
    ...routes('platform', 'platform', [...tenantRecordRoutes(deps, tenants), ...requestRoutes(deps, tenants, bundles, kinds), ...deploymentRoutes(deps, tenants), ...modelRoutes(deps), modelEvidenceRoute(deps), ...usageRoutes(deps, tenants, kinds.catalogue, usage), ...trialRoutes(deps, sources)]),
    ...changeRoutes(deps, sources, 'platform', '/platform'),
  ];
}
