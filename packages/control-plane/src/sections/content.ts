/** What a tenant's packs offer, how it adapts them, and how their actions reach its systems. */
import { BINDING_KIND, CONNECTOR_KIND, type Registry } from '@ameen/action-gateway';
import { currentTenant, type ActionBinding, type ConnectorDef, type JsonObject } from '@ameen/kernel';
import { OVERLAY_KIND, readOverlay } from '@ameen/packs';
import { claimsHuman } from '../claims.js';
import { movesOf } from '../connect/routing.js';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { packsOf } from '../pack-fit.js';
import { routes, type Call, type Route } from '../route.js';

export function contentRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { registry, overlays, gateway, policy } = deps;
  const submit = async ({ scope, input, by }: Call, kind: string, payload: JsonObject): Promise<object> => ({ change: await policy.approvals.submit(scope, { kind, payload, reason: input.text('reason'), maker: by }) });
  const propose = <T>(from: Registry<T>, field: string, kind: string) => async (call: Call): Promise<object> => submit(call, kind, (await from.propose(call.scope, call.input.json(field) as unknown as T, call.by)).payload);
  const proposeOverlay = async (call: Call): Promise<object> => {
    const overlay = readOverlay(call.input.json('overlay'));
    if ((overlay.disclosures ?? []).some(({ text }) => claimsHuman(text))) throw invalid('a notice says that the assistant is a person');
    const { payload } = await overlays.propose(call.scope, overlay as unknown as JsonObject, call.by);
    return { ...(await submit(call, OVERLAY_KIND, payload)), moves: await movesOf(deps, call.scope, overlay) };
  };
  return [
    ...routes('tenant', 'packs', [
      {
        method: 'GET', path: '/packs', permission: ['config.read'], writes: false, input: NONE, summary: 'The packs of this tenant with their versions, how its overlays fit every loaded version, and what is wrong when they cannot be served.',
        run: async ({ scope }) => packsOf(deps, scope, currentTenant().packIds),
      },
      { method: 'GET', path: '/overlays/proposals', permission: ['config.read'], writes: false, input: PAGE, summary: 'Overlays that were proposed.', run: async ({ scope, input }) => overlays.proposals(scope, input.page()) },
      { method: 'POST', path: '/overlays/changes', permission: ['config.propose'], writes: true, input: { overlay: 'json', reason: 'reason' }, summary: 'Checks an overlay and asks for it to take effect. A second person decides. Names plain requests that would go elsewhere than they do now.', run: proposeOverlay },
    ]),
    ...routes('tenant', 'actions', [
      {
        method: 'GET', path: '/actions', permission: ['config.read'], writes: false, input: NONE, summary: 'The actions of this tenant, and where each one goes.',
        async run({ scope }) {
          const actions = await registry.actions(scope);
          const items = await Promise.all(actions.map(async ({ id, version, title, access, riskTier, confirmation }) => {
            const own = await gateway.bindings.active(scope, id);
            const from = own ? own.value : await registry.defaultBinding(scope, id);
            return { id, version, title, access, riskTier, confirmation, binding: from ? { source: own ? 'tenant' : 'pack', state: own?.state ?? 'approved', target: from.target } : null };
          }));
          return { items };
        },
      },
      { method: 'GET', path: '/bindings', permission: ['config.read'], writes: false, input: PAGE, summary: 'The bindings this tenant has made.', run: async ({ scope, input }) => gateway.bindings.list(scope, input.page()) },
      { method: 'POST', path: '/bindings/changes', permission: ['config.propose'], writes: true, input: { binding: 'json', reason: 'reason' }, summary: 'Asks for an action to be bound to a system. A second person decides.', run: propose<ActionBinding>(gateway.bindings, 'binding', BINDING_KIND) },
      { method: 'POST', path: '/bindings/revoke', permission: ['config.propose'], writes: true, input: { id: 'text' }, summary: 'Takes a binding out of use at once.', run: async ({ scope, input, by }) => ({ revoked: await gateway.bindings.revoke(scope, input.text('id'), by) }) },
    ]),
    ...routes('tenant', 'connectors', [
      { method: 'GET', path: '/connectors', permission: ['config.read'], writes: false, input: PAGE, summary: 'The connections to this tenant\'s systems. Credentials are named, never shown.', run: async ({ scope, input }) => gateway.connectors.list(scope, input.page()) },
      { method: 'POST', path: '/connectors/changes', permission: ['config.propose'], writes: true, input: { connector: 'json', reason: 'reason' }, summary: 'Asks for a connection to be set up or changed. A second person decides.', run: propose<ConnectorDef>(gateway.connectors, 'connector', CONNECTOR_KIND) },
      { method: 'POST', path: '/connectors/revoke', permission: ['config.propose'], writes: true, input: { id: 'text' }, summary: 'Takes a connection out of use at once.', run: async ({ scope, input, by }) => ({ revoked: await gateway.connectors.revoke(scope, input.text('id'), by) }) },
    ]),
  ];
}
