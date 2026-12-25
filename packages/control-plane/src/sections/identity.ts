/** Keys, token issuers, host names, roles, and the agents and exchanges of a tenant. */
import { HOST_CHANGE, ISSUER_CHANGE, ROLES, type AgentIdentity, type RoleAssignment } from '@ameen/identity';
import { ErrorCodes, PlatformError, type ActorKind, type JsonObject } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { routes, type Call, type Route } from '../route.js';

export const notFound = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such item');

export const changed = (): PlatformError => new PlatformError(ErrorCodes.CONFLICT, 'control plane: this was changed since it was looked at');

function subjectOf(call: Call): RoleAssignment['subject'] {
  const kind = call.input.text('kind');
  if (kind !== 'staff' && kind !== 'service') throw invalid('roles are given to staff or to a service');
  return { kind: kind as ActorKind, id: call.input.text('subject') };
}

/** Whether it is to be disabled. When the request does not say, it stays as it is: nobody is let back in by a request that does not mention it. */
const statusOf = ({ input }: Call, now: AgentIdentity['status'] | undefined): AgentIdentity['status'] => (input.has('disabled') ? (input.flag('disabled') ? 'disabled' : 'active') : (now ?? 'active'));

function hostAction({ input }: Call): 'bind' | 'unbind' {
  const action = input.text('action');
  if (action !== 'bind' && action !== 'unbind') throw invalid('the action is bind or unbind');
  return action;
}

function keyRoutes({ identity }: ControlPlaneDeps): readonly Route[] {
  const { apiKeys } = identity;
  // The one answer that holds a key. It is not recorded, not logged and cannot be asked for again.
  const shown = ({ info, key }: Awaited<ReturnType<typeof apiKeys.issue>>): object => ({ key: info, secret: key.reveal() });
  const days = ({ input }: Call): { readonly expiresInDays?: number } => (input.has('expiresInDays') ? { expiresInDays: input.integer('expiresInDays') } : {});
  return routes('tenant', 'keys', [
    { method: 'GET', path: '/keys', permission: ['keys.read'], writes: false, input: PAGE, summary: 'The API keys, without their secrets.', run: async ({ scope, input }) => apiKeys.list(scope, input.page()) },
    {
      method: 'POST', path: '/keys', permission: ['keys.manage'], writes: true, input: { name: 'text', roles: 'texts?', scopes: 'texts?', expiresInDays: 'integer?' }, summary: 'Issues an API key. The answer holds its secret, once.',
      run: async (call) => shown(await apiKeys.issue(call.scope, { name: call.input.text('name'), roles: call.input.texts('roles') ?? [], scopes: call.input.texts('scopes') ?? [], ...days(call), by: call.by })),
    },
    {
      method: 'POST', path: '/keys/:id/rotate', permission: ['keys.manage'], writes: true, input: { overlapHours: 'integer?', expiresInDays: 'integer?' }, summary: 'Issues a key in place of another. The answer holds the new secret, once.',
      run: async (call) => shown(await apiKeys.rotate(call.scope, call.params['id'] as string, { by: call.by, overlapHours: call.input.optionalInteger('overlapHours') ?? 0, ...days(call) })),
    },
    { method: 'POST', path: '/keys/:id/revoke', permission: ['keys.manage'], writes: true, input: NONE, summary: 'Stops a key for good, and every key that was issued with it.', run: async ({ scope, params, by }) => ({ key: await apiKeys.revoke(scope, params['id'] as string, by) }) },
  ]);
}

export function identityRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { identity, policy } = deps;
  const submit = async ({ scope, input, by }: Call, kind: string, payload: JsonObject): Promise<object> => ({ change: await policy.approvals.submit(scope, { kind, payload, reason: input.text('reason'), maker: by }) });
  return [
    ...keyRoutes(deps),
    ...routes('tenant', 'identity', [
      { method: 'GET', path: '/issuers', permission: ['identity.read'], writes: false, input: NONE, summary: 'The token issuers this tenant accepts.', run: async ({ scope }) => ({ items: await identity.issuers.list(scope) }) },
      {
        method: 'POST', path: '/issuers/changes', permission: ['identity.manage'], writes: true, input: { config: 'json?', remove: 'text?', reason: 'reason' }, summary: 'Asks for an issuer to be set or removed. A second person decides.',
        async run(call) {
          const { input, scope } = call;
          if (input.has('config') === input.has('remove')) throw invalid('give either the configuration of an issuer or the name of one to remove');
          return submit(call, ISSUER_CHANGE, await identity.changes.issuer(scope, input.has('config') ? { config: input.json('config') } : { remove: input.text('remove') }));
        },
      },
      { method: 'GET', path: '/hosts', permission: ['identity.read'], writes: false, input: NONE, summary: 'The host names of this tenant.', run: async ({ scope }) => ({ items: await identity.hosts.list(scope) }) },
      { method: 'POST', path: '/hosts/challenge', permission: ['tenant.manage'], writes: false, input: { host: 'text' }, summary: 'The DNS record that shows a name to be this tenant\'s own.', run: async ({ scope, input }) => ({ challenge: identity.changes.hostChallenge(scope, input.text('host')) }) },
      { method: 'POST', path: '/hosts/changes', permission: ['tenant.manage'], writes: true, input: { action: 'text', host: 'text', reason: 'reason' }, summary: 'Asks for a host name to be bound or released. A second person decides.', run: async (call) => submit(call, HOST_CHANGE, await identity.changes.host(call.scope, { action: hostAction(call), host: call.input.text('host') })) },
      { method: 'GET', path: '/exchanges', permission: ['identity.read'], writes: false, input: NONE, summary: 'How customers\' tokens are exchanged for each system.', run: async ({ scope }) => ({ items: await identity.exchanges.list(scope) }) },
      {
        method: 'PUT', path: '/exchanges', permission: ['identity.manage'], writes: true, input: { audience: 'text', exchanger: 'text', settings: 'json', version: 'integer' }, summary: 'Sets how a customer\'s token is exchanged for one system, at a service the operator set up. The version is the one that was seen, or 0 for a new one.',
        run: async ({ scope, input, by }) => ({ exchange: await identity.exchanges.configure(scope, { audience: input.text('audience'), exchanger: input.text('exchanger'), settings: input.json('settings'), by }, { ifVersion: input.integer('version') }) }),
      },
      { method: 'POST', path: '/exchanges/remove', permission: ['identity.manage'], writes: true, input: { audience: 'text' }, summary: 'Removes an exchange.', run: async ({ scope, input, by }) => ({ removed: await identity.exchanges.remove(scope, input.text('audience'), by) }) },
    ]),
    ...routes('tenant', 'roles', [
      {
        method: 'GET', path: '/roles', permission: ['roles.read'], writes: false, input: PAGE, summary: 'Who holds which role, and what each role may do.',
        run: async ({ scope, input }) => ({ ...(await identity.roles.list(scope, input.page())), catalogue: Object.entries(ROLES).filter(([, { level }]) => level === 'tenant').map(([name, { permissions }]) => ({ name, permissions })) }),
      },
      {
        method: 'PUT', path: '/roles', permission: ['roles.manage'], writes: true, input: { kind: 'text', subject: 'text', roles: 'texts?', disabled: 'flag?', version: 'integer' }, summary: 'Sets the roles of a person or a service, or disables them. Nobody sets their own. The version is the one that was seen, or 0 for somebody new; what is not given stays as it is.',
        async run(call) {
          const subject = subjectOf(call);
          const now = await identity.roles.assignment(call.scope, subject);
          return { assignment: await identity.roles.assign(call.scope, { subject, roles: call.input.texts('roles') ?? now?.roles ?? [], status: statusOf(call, now?.status), by: call.by }, { ifVersion: call.input.integer('version') }) };
        },
      },
    ]),
    ...routes('tenant', 'agents', [
      { method: 'GET', path: '/agents', permission: ['identity.read'], writes: false, input: PAGE, summary: 'The agents of this tenant and what each may ask for.', run: async ({ scope, input }) => identity.agents.list(scope, input.page()) },
      {
        method: 'PUT', path: '/agents', permission: ['actions.manage'], writes: true, input: { id: 'text', displayName: 'text', scopes: 'texts?', disabled: 'flag?', version: 'integer' }, summary: 'Registers an agent with the actions it may ask for, or disables it. The version is the one that was seen, or 0 for a new one; what is not given stays as it is.',
        async run(call) {
          const { scope, input, by } = call;
          const now = await identity.agents.get(scope, input.text('id'));
          return { agent: await identity.agents.register(scope, { id: input.text('id'), displayName: input.text('displayName'), scopes: input.texts('scopes') ?? now?.scopes ?? [], status: statusOf(call, now?.status), by }, { ifVersion: input.integer('version') }) };
        },
      },
    ]),
  ];
}
