/**
 * Where the platform keeps something about a customer, all of it in one place: what a request about
 * personal data gives out and erases, and what the retention schedule of a tenant can name. The
 * whole list, with what is not here and why: docs/decisions/0113-where-personal-data-is.md.
 */
import type { ActionGateway } from '@ameen/action-gateway';
import type { AgentRuntime } from '@ameen/agent-runtime';
import { cryptoRegistry, type Clock, type StoragePort } from '@ameen/kernel';
import { usageSource, usageTarget, type ModelGateway } from '@ameen/model-gateway';
import { createDecisionFacts, limitsSource, type DecisionFacts } from '@ameen/policy';
import type { Keeping, Trust } from '@ameen/trust';
import type { Calls } from './calls/index.js';
import { errorFields, type Log } from './log.js';
import { sessionsSource } from './sessions.js';
import type { WhatsApp } from './whatsapp/index.js';

/** What is remembered of each decision, for a change of rules to be tried on it. Whom it is about is named as the ledger names them. */
export function decisionFactsOf({ storage, trust, clock, log }: { readonly storage: StoragePort; readonly trust: Pick<Trust, 'persons' | 'erasures'>; readonly clock: Clock; readonly log: Log }): DecisionFacts {
  const { persons, erasures } = trust;
  return createDecisionFacts({
    kv: storage.kv, clock, crypto: cryptoRegistry, erasures,
    names: { of: async (scope, value) => (await persons.digest(scope, value)).value, all: async (scope, subjectId) => (await persons.known(scope, subjectId)).digests.map(({ value }) => value) },
    // The request is not touched by it. Every effect of a change of rules counts what is missing.
    onLost: (why) => log('warn', 'policy.facts.not_kept', typeof why === 'string' ? { reason: why } : errorFields(why)),
  });
}

export function keepingOf({ storage, models, gateway, runtime, facts, whatsapp, calls }: { readonly calls: Pick<Calls, 'source'>; readonly whatsapp: Pick<WhatsApp, 'source'>; readonly facts: Pick<DecisionFacts, 'source' | 'target'>; readonly storage: StoragePort; readonly models: Pick<ModelGateway, 'usage'>; readonly gateway: Pick<ActionGateway, 'personal'>; readonly runtime: Pick<AgentRuntime, 'personal'> }): Required<Keeping> {
  const { source, targets, turnsOf } = runtime.personal;
  return {
    // What only counts comes before the conversations: it is found by the turns of the person, which go with those. The
    // conversations come before the actions, so that a turn that runs has ended when its actions are looked for.
    sources: [usageSource(models.usage, turnsOf), limitsSource({ kv: storage.kv, crypto: cryptoRegistry }), source, whatsapp.source, calls.source, ...gateway.personal, facts.source, sessionsSource({ storage, crypto: cryptoRegistry })],
    targets: [...targets, usageTarget(models.usage), facts.target],
    turnsOf,
  };
}
