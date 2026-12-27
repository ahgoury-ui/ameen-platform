/**
 * Where texts go by the data of a tenant's packs alone, without a conversation, a model or a
 * record: what the engine itself would do first with each. For whoever wants to know what a change
 * of that data does to requests that are answered today.
 */
import type { PackRegistryPort, TenantScope } from '@ameen/kernel';
import { loadPackView } from './pack-view.js';
import { prepareMatcher } from './patterns.js';
import { routeByData } from './router.js';

export interface TextPlace {
  readonly agent?: string;
  readonly subAgent?: string;
  readonly action?: string;
  /** The rule that decided it, where one did. */
  readonly rule?: string;
}

export async function placesOf(packs: PackRegistryPort, scope: TenantScope, texts: readonly string[]): Promise<readonly TextPlace[]> {
  const view = await loadPackView(packs, scope);
  const places: TextPlace[] = [];
  for (const text of texts) {
    const { agent, subAgent, action, ruleId } = routeByData(view, await prepareMatcher(text, view.patterns, undefined, view.valuePatterns));
    places.push({ ...(agent ? { agent: agent.id } : {}), ...(subAgent ? { subAgent: subAgent.id } : {}), ...(action ? { action: action.id } : {}), ...(ruleId === undefined ? {} : { rule: ruleId }) });
  }
  return places;
}
