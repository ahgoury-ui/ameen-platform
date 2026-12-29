/**
 * Where the platform keeps something about a customer, all of it in one place: what a request about
 * personal data gives out and erases, and what the retention schedule of a tenant can name. The
 * whole list, with what is not here and why: docs/decisions/0113-where-personal-data-is.md.
 */
import type { ActionGateway } from '@ameen/action-gateway';
import type { AgentRuntime } from '@ameen/agent-runtime';
import { cryptoRegistry, type StoragePort } from '@ameen/kernel';
import { usageSource, usageTarget, type ModelGateway } from '@ameen/model-gateway';
import { limitsSource } from '@ameen/policy';
import type { Keeping } from '@ameen/trust';
import { sessionsSource } from './sessions.js';

export function keepingOf({ storage, models, gateway, runtime }: { readonly storage: StoragePort; readonly models: Pick<ModelGateway, 'usage'>; readonly gateway: Pick<ActionGateway, 'personal'>; readonly runtime: Pick<AgentRuntime, 'personal'> }): Required<Keeping> {
  const { source, target, turnsOf } = runtime.personal;
  return {
    // What only counts comes before the conversations: it is found by the turns of the person, which go with those. The
    // conversations come before the actions, so that a turn that runs has ended when its actions are looked for.
    sources: [usageSource(models.usage, turnsOf), limitsSource({ kv: storage.kv, crypto: cryptoRegistry }), source, ...gateway.personal, sessionsSource({ storage, crypto: cryptoRegistry })],
    targets: [target, usageTarget(models.usage)],
    turnsOf,
  };
}
