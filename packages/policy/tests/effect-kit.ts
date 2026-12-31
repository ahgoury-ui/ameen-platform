/** Past requests for the tests of a trial: what policy was asked, and what is remembered of it. */
import { cryptoRegistry, sessionName, tenantScope, type PolicyRequest, type TenantScope } from '@ameen/kernel';
import { factsToKeep } from '../src/effect/facts.js';
import type { FieldName } from '../src/effect/named.js';
import type { PastRequest } from '../src/effect/past.js';
import { createTrial, type Trial, type Verdict } from '../src/effect/trial.js';
import { loadRuleSet } from '../src/rules/load.js';
import type { RuleSet } from '../src/rules/types.js';
import { SHOP, action, request } from './fakes.js';

export const digestOf = (value: string): string => cryptoRegistry.hash('sha-256', `named ${value}`).value;
export const named = async (_scope: TenantScope, value: string): Promise<string> => digestOf(value);
export const fieldName: FieldName = async (field, value) => (field === 'session.id' ? sessionName(cryptoRegistry, SHOP, value) : digestOf(value));

/** An action with an argument of each kind that matters: an amount, a number, a choice, a text and one that is personal. */
export const refund = action({
  slots: [
    { name: 'total', type: 'amount', required: true, description: 'How much', classification: 'financial' }, { name: 'items', type: 'integer', required: false, description: 'How many' },
    { name: 'why', type: 'enum', required: false, description: 'Why', values: ['late', 'broken'] }, { name: 'note', type: 'string', required: false, description: 'Anything' },
    { name: 'born', type: 'date', required: false, description: 'A birthday', classification: 'personal' },
  ],
});
export const asked = (args: PolicyRequest['args'], at: number, more: Partial<PolicyRequest> = {}): PolicyRequest => request({ action: refund, args, ...more }, at);

export async function past(one: PolicyRequest, index = 0, withFacts = true): Promise<PastRequest> {
  const { id, version, access, riskTier } = one.action;
  const facts = await factsToKeep(tenantScope(SHOP), one, named, cryptoRegistry);
  return { id: `rcp_${index}`, at: Date.parse(one.at), action: { id, version, access, riskTier }, session: sessionName(cryptoRegistry, SHOP, one.sessionId), ...(one.customer.id === undefined ? {} : { customer: digestOf(one.customer.id) }), ...(withFacts ? { facts: JSON.parse(JSON.stringify(facts)) } : {}) };
}

export const rules = (rulesOf: RuleSet['rules'], more: Partial<RuleSet> = {}): RuleSet => ({ schema: 1, version: 'v', rules: rulesOf, ...more });
export const ALWAYS = { field: 'action.id', op: 'exists', value: true } as const;

export const trialOf = (before: RuleSet, after: RuleSet, completeSince = Number.NEGATIVE_INFINITY): Promise<Trial> => createTrial({ before: loadRuleSet(before), after: loadRuleSet(after), completeSince, finish: (_action, decision) => decision, name: fieldName });

export async function tried(before: RuleSet, after: RuleSet, requests: readonly PastRequest[], completeSince?: number): Promise<Verdict[]> {
  const trial = await trialOf(before, after, completeSince);
  return requests.map((one) => trial.next(one));
}
