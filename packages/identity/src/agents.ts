/**
 * Agent identity. Every agent of a tenant is registered under its own id with the scopes it may
 * use; the principal an agent acts as is made here from that registration and from nothing the
 * agent, a pack or a model says about itself. An agent that is not registered, or is disabled,
 * has no principal.
 */
import { tenantIdOf, type ActorRef, type JsonObject, type PageOptions, type Principal, type TenantScope, type WriteCondition } from '@ameen/kernel';
import { checkedText, forbidden, invalid, iso, recordedChange, recordRefusal, withVersion, writeOver, type IdentityDeps, type Stored } from './common.js';
import { actorOf, checkScopes, guardGrant, personOf, type Roles } from './roles.js';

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
  /** Registers an agent or replaces its registration. Needs `actions.manage`; the scopes given are bounded by what the giver holds, unless the giver may grant scopes. */
  register(scope: TenantScope, input: { readonly id: string; readonly displayName: string; readonly scopes: readonly string[]; readonly status?: AgentIdentity['status']; readonly by: Principal }, over?: WriteCondition): Promise<AgentIdentity>;
  get(scope: TenantScope, id: string): Promise<Stored<AgentIdentity> | undefined>;
  /** By id. */
  list(scope: TenantScope, options?: PageOptions): Promise<{ readonly items: readonly Stored<AgentIdentity>[]; readonly cursor?: string }>;
  /**
   * The principal the agent acts as now, with the scopes of its registration at this moment.
   * `actingFor` is the authenticated principal whose conversation the agent serves: the person
   * behind it is carried on the agent's principal as `responsible`. `forbidden` when the agent has no identity.
   */
  principalOf(scope: TenantScope, id: string, actingFor?: Principal): Promise<Principal>;
}

async function read(deps: IdentityDeps, scope: TenantScope, id: string): Promise<Stored<AgentIdentity> | undefined> {
  if (typeof id !== 'string' || !AGENT_ID.test(id)) return undefined;
  const found = await deps.storage.kv.get<JsonObject>(scope, AGENTS, id);
  return found && withVersion<AgentIdentity>(found);
}

/** Who an agent answers for while it serves someone: the person behind that principal, or the customer. */
function behind(tenantId: string, actingFor: Principal | undefined): Principal['responsible'] {
  if (actingFor === undefined) return undefined;
  if (actingFor.tenantId !== tenantId) throw forbidden('other_tenant', 'the agent cannot act for a principal of another tenant');
  const person = personOf(actingFor) ?? (actingFor.kind === 'customer' ? { kind: actingFor.kind, id: actingFor.id } : undefined);
  return person ? Object.freeze({ kind: person.kind, id: person.id }) : undefined;
}

export function createAgents(deps: IdentityDeps, roles: Pick<Roles, 'authorize'>): Agents {
  return {
    async register(scope, input, over = {}) {
      if (typeof input.id !== 'string' || !AGENT_ID.test(input.id)) throw invalid('an agent id is 1 to 64 lowercase letters, digits, dots, hyphens or underscores');
      await roles.authorize(scope, input.by, 'actions.manage');
      const status = input.status ?? 'active';
      if (status !== 'active' && status !== 'disabled') throw invalid('status must be active or disabled');
      const actor = actorOf(input.by);
      const agent: AgentIdentity = { id: input.id, displayName: checkedText(input.displayName, 'displayName', 128), scopes: checkScopes(input.scopes), status, updatedAt: iso(deps.clock.now()), updatedBy: actor };
      // An agent is never given what the one who registers it could not use or grant.
      await guardGrant(deps, scope, input.by, [], agent.scopes, `agent:${agent.id}`);
      const condition = await writeOver(deps, scope, AGENTS, agent.id, over);
      await recordedChange(deps, scope, 'identity.agent.registered', actor, `agent:${agent.id}`, { id: agent.id, scopes: [...agent.scopes], status }, () => deps.storage.kv.set(scope, AGENTS, agent.id, agent as unknown as JsonObject, condition));
      return agent;
    },
    get: (scope, id) => read(deps, scope, id),
    async list(scope, options = {}) {
      const { items, cursor } = await deps.storage.kv.list(scope, AGENTS, options);
      return { items: items.map((entry) => withVersion<AgentIdentity>(entry)), ...(cursor === undefined ? {} : { cursor }) };
    },
    async principalOf(scope, id, actingFor) {
      const tenantId = tenantIdOf(scope);
      const agent = await read(deps, scope, id);
      if (!agent || agent.status !== 'active') {
        const reason = agent ? 'agent_disabled' : 'agent_unknown';
        await recordRefusal(deps, scope, 'identity.agent.refused', `agent:${String(id).slice(0, 64)}`, { reason });
        throw forbidden(reason, 'this agent has no identity in this tenant');
      }
      const responsible = behind(tenantId, actingFor);
      return Object.freeze({ kind: 'agent', id: agent.id, tenantId, authLevel: 'authenticated', roles: [], scopes: Object.freeze([...agent.scopes]), authenticatedAt: iso(deps.clock.now()), ...(responsible ? { responsible } : {}) });
    },
  };
}

