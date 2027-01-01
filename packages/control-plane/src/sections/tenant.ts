/** The caller's own sign-in, what the tenant is, how its channel behaves, and its kill switch. */
import { currentTenant, type JsonObject } from '@ameen/kernel';
import { permissionsOf } from '@ameen/identity';
import type { RuntimeMode } from '@ameen/agent-runtime';
import { claimsHuman } from '../claims.js';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, invalid } from '../input.js';
import { routes, type Call, type Route } from '../route.js';

const MODES: readonly RuntimeMode[] = ['normal', 'safe', 'stopped'];
export function modeOf(text: string): RuntimeMode {
  if (!(MODES as readonly string[]).includes(text)) throw invalid('the mode is normal, safe or stopped');
  return text as RuntimeMode;
}

/** What the console needs to know to show the parts that will answer. What answers is decided here, for each request. */
export function whoAmI({ by, scope }: Call): JsonObject {
  return { id: by.id, tenantId: scope.tenantId, roles: [...by.roles], permissions: [...permissionsOf(by.roles)], ...(by.expiresAt === undefined ? {} : { expiresAt: by.expiresAt }) };
}

export function tenantRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { identity, web, runtime } = deps;
  return [
    ...routes('tenant', 'session', [{ method: 'GET', path: '/me', permission: 'signed-in', writes: false, input: NONE, summary: 'Who is signed in, and what they may do.', run: async (call) => whoAmI(call) }]),
    ...routes('tenant', 'tenant', [
      {
        method: 'GET', path: '/tenant', permission: ['tenant.read', 'config.read'], writes: false, input: NONE, summary: 'What the operator has set for this tenant, and what it has set for its channel.',
        async run({ scope }) {
          const [{ settings, version }, { version: access, ...rest }] = [await web.read(scope), await identity.access.read(scope)];
          return { tenant: currentTenant(), web: settings, access: rest, versions: { web: version, access } };
        },
      },
      { method: 'PUT', path: '/tenant/web', permission: ['tenant.manage'], writes: true, input: { settings: 'json', version: 'integer' }, summary: 'Sets which sites may embed the channel, the time zone and the limits below those of the deployment, in place of the version that was seen.', run: async ({ scope, input, by }) => {
        const settings = input.json('settings');
        const name = (settings['brand'] as JsonObject | undefined)?.['name'];
        if (typeof name === 'string' && claimsHuman(name)) throw invalid('the name says that the assistant is a person');
        return { web: await web.set(scope, settings as never, by, { ifVersion: input.integer('version') }) };
      } },
      { method: 'PUT', path: '/tenant/access', permission: ['tenant.manage'], writes: true, input: { anonymousCustomers: 'flag', version: 'integer' }, summary: 'Sets whether customers are served who have not signed in, in place of the version that was seen.', run: async ({ scope, input, by }) => ({ access: await identity.access.set(scope, { anonymousCustomers: input.flag('anonymousCustomers') }, by, { ifVersion: input.integer('version') }) }) },
    ]),
    ...routes('tenant', 'switches', [
      { method: 'GET', path: '/switches', permission: ['config.read', 'switches.set', 'audit.read'], writes: false, input: NONE, summary: 'The mode in force: normal, safe or stopped.', run: async ({ scope }) => ({ mode: await runtime.switches.mode(scope) }) },
      {
        method: 'PUT', path: '/switches', permission: ['switches.set'], writes: true, trial: true, input: { mode: 'text', reason: 'reason' }, summary: 'Sets the kill switch of this tenant. One person may, because it must not wait.',
        async run({ scope, input, by }) {
          await runtime.switches.set(scope, { mode: modeOf(input.text('mode')), by: actorOf(by), reason: input.text('reason') });
          return { mode: await runtime.switches.mode(scope) };
        },
      },
    ]),
  ];
}
