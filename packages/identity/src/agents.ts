/**
 * Agent identity. Every agent of a tenant is registered under its own id with the scopes it may
 * use; the principal an agent acts as is made here from that registration and from nothing the
 * agent, a pack or a model says about itself. An agent that is not registered, or is disabled,
 * has no principal.
 */
import { tenantIdOf, type ActorRef, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { checkedText, forbidden, invalid, iso, recordedChange, recordRefusal, type IdentityDeps } from './common.js';
import { checkScopes } from './roles.js';

export const AGENTS = 'identity.agents';
const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface AgentIdentity {
  readonly id: string;
  readonly displayName: string;
  /** What the agent may ask for, such as `action:orders.*`. Nothing outside these is ever authorised for it. */
  readonly scopes: readonly string[];
  readonly status: 'active' | 'disabled';
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

export interface Agents {
  /** Registers an agent or replaces its registration. */
  register(scope: TenantScope, input: { readonly id: string; readonly displayName: string; readonly scopes: readonly string[]; readonly status?: AgentIdentity['status']; readonly actor: ActorRef }): Promise<AgentIdentity>;
  get(scope: TenantScope, id: string): Promise<AgentIdentity | undefined>;
  /** The principal the agent acts as now, with the scopes of its registration at this moment. `forbidden` when it has none. */
  principalOf(scope: TenantScope, id: string): Promise<Principal>;
}

async function read(deps: IdentityDeps, scope: TenantScope, id: string): Promise<AgentIdentity | undefined> {
  if (typeof id !== 'string' || !AGENT_ID.test(id)) return undefined;
  return (await deps.storage.kv.get<JsonObject>(scope, AGENTS, id))?.value as unknown as AgentIdentity | undefined;
}

export function createAgents(deps: IdentityDeps): Agents {
  return {
    async register(scope, input) {
      if (typeof input.id !== 'string' || !AGENT_ID.test(input.id)) throw invalid('an agent id is 1 to 64 lowercase letters, digits, dots, hyphens or underscores');
      const status = input.status ?? 'active';
      if (status !== 'active' && status !== 'disabled') throw invalid('status must be active or disabled');
      const agent: AgentIdentity = { id: input.id, displayName: checkedText(input.displayName, 'displayName', 128), scopes: checkScopes(input.scopes), status, updatedAt: iso(deps.clock.now()), updatedBy: input.actor };
      await recordedChange(deps, scope, 'identity.agent.registered', input.actor, `agent:${agent.id}`, { id: agent.id, scopes: [...agent.scopes], status }, () => deps.storage.kv.set(scope, AGENTS, agent.id, agent as unknown as JsonObject));
      return agent;
    },
    get: (scope, id) => read(deps, scope, id),
    async principalOf(scope, id) {
      const tenantId = tenantIdOf(scope);
      const agent = await read(deps, scope, id);
      if (!agent || agent.status !== 'active') {
        const reason = agent ? 'agent_disabled' : 'agent_unknown';
        await recordRefusal(deps, scope, 'identity.agent.refused', `agent:${String(id).slice(0, 64)}`, { reason });
        throw forbidden(reason, 'this agent has no identity in this tenant');
      }
      return Object.freeze({ kind: 'agent', id: agent.id, tenantId, authLevel: 'authenticated', roles: [], scopes: Object.freeze([...agent.scopes]), authenticatedAt: iso(deps.clock.now()) });
    },
  };
}

