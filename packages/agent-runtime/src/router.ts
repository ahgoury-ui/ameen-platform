/**
 * Routing by the packs' data alone: rules first, in order, then weighted patterns for agents,
 * sub-agents and actions. A rule may stand behind the others, or behind the patterns: so what a
 * pack answers stays with it, whatever words a tenant adds. Nothing here calls a model. The same text and the same packs always give
 * the same route.
 */
import type { ActionDef, TurnRouteTrace } from '@ameen/kernel';
import type { AgentView, Hint, PackView, SubAgentView } from './pack-view.js';
import type { Matcher } from './patterns.js';

/** Below this, the patterns have not decided which agent a text is for. */
export const CONFIDENCE_THRESHOLD = 0.35;
/** What a route is worth when its last step was the first thing on the list and no pattern. */
const DEFAULTED = 0.3;

export interface Route {
  readonly agent?: AgentView;
  readonly subAgent?: SubAgentView;
  readonly action?: ActionDef;
  readonly decidedBy: TurnRouteTrace['decidedBy'];
  readonly ruleId?: string;
  readonly confidence: number;
  /** What the patterns left open: which agent, or which action of the agent. */
  readonly unsure?: 'agent' | 'action';
  /** The text is no request to change anything: only an action that reads may be chosen for it. */
  readonly readsOnly?: boolean;
  /** Which action is meant is asked of the customer: it is not chosen by default, and not by a model. */
  readonly ask?: boolean;
  /** Where no model places it, which action is meant is asked of the customer. */
  readonly noDefault?: boolean;
  /** A rule placed the text at an action that changes something, and the text does not read as a request to do it: the customer is asked whether that is meant before anything else. */
  readonly tentative?: boolean;
}

interface Scored<T> {
  readonly top?: T;
  readonly confidence: number;
}

/**
 * The number of matching patterns times the weight. The confidence is half the winner's share of
 * all points and half its lead over the second, as the previous platform counted it.
 */
function score<T>(items: readonly T[], hintOf: (item: T) => Hint | undefined, text: Matcher): Scored<T> {
  const ranked = items
    .map((item) => {
      const hint = hintOf(item);
      return { item, points: hint ? hint.patterns.filter((pattern) => text.test(pattern)).length * hint.weight : 0 };
    })
    .sort((a, b) => b.points - a.points);
  const [first, second] = ranked;
  if (!first || first.points === 0) return { confidence: 0 };
  const total = ranked.reduce((sum, { points }) => sum + points, 0);
  const lead = (first.points - (second?.points ?? 0)) / first.points;
  return { top: first.item, confidence: Math.round(Math.min(1, 0.5 * (first.points / total) + 0.5 * (0.4 + 0.6 * lead)) * 1000) / 1000 };
}

function actionsOf(view: PackView, ids: readonly string[]): ActionDef[] {
  return ids.flatMap((id) => view.actions.get(id) ?? []);
}

/** Within an agent: the sub-agent by its patterns, then the action by its own. Without a sub-agent that matches, the action is looked for in the whole agent. */
export function routeWithin(view: PackView, agent: AgentView, text: Matcher, fixed: { readonly subAgent?: string; readonly action?: string } = {}): Pick<Route, 'subAgent' | 'action' | 'unsure' | 'confidence'> {
  const named = fixed.action === undefined ? undefined : view.actions.get(fixed.action);
  const subs = score(agent.subAgents, (sub) => sub.routing, text);
  const subAgent = agent.subAgents.find(({ id }) => id === fixed.subAgent) ?? (named && agent.subAgents.find(({ actions }) => actions.includes(named.id))) ?? subs.top;
  if (named && subAgent?.actions.includes(named.id)) return { subAgent, action: named, confidence: 1 };
  const pool = subAgent ? subAgent.actions : agent.subAgents.flatMap(({ actions }) => actions);
  const found = score(actionsOf(view, pool), (action) => view.tools.get(action.id)?.routing, text);
  // A sub-agent with one action leaves nothing open.
  const [only, ...others] = subAgent ? actionsOf(view, subAgent.actions) : [];
  if (!found.top && only && others.length === 0) return { ...(subAgent ? { subAgent } : {}), action: only, confidence: subAgent === subs.top ? subs.confidence || 1 : 1 };
  if (!found.top) return { ...(subAgent ? { subAgent } : {}), unsure: 'action', confidence: DEFAULTED };
  const home = subAgent ?? agent.subAgents.find(({ actions }) => actions.includes((found.top as ActionDef).id));
  return { ...(home ? { subAgent: home } : {}), action: found.top, confidence: (subAgent === subs.top ? subs.confidence || 1 : 1) * found.confidence };
}

function placeOfRule(view: PackView, text: Matcher, rule: PackView['rules'][number]): Route | undefined {
  if (!rule.all.every((pattern) => text.test(pattern)) || rule.none.some((pattern) => text.test(pattern))) return undefined;
  const agent = view.agents.find(({ id }) => id === rule.agent);
  if (!agent) return undefined;
  const within = routeWithin(view, agent, text, rule);
  return { agent, ...within, decidedBy: 'rule', ruleId: rule.id, confidence: within.action ? 0.99 : DEFAULTED };
}

function routeByRule(view: PackView, text: Matcher, after?: 'rules' | 'patterns'): Route | undefined {
  for (const rule of view.rules) {
    const route = rule.after === after ? placeOfRule(view, text, rule) : undefined;
    if (route) return route;
  }
  return undefined;
}

/** Where each rule that fits would place the text, in their order, whichever of them decides. */
export const everyRule = (view: PackView, text: Matcher): Route[] => view.rules.flatMap((rule) => placeOfRule(view, text, rule) ?? []);

/** Where the rules behind this one would place the text, in their order. */
export function rulesAfter(view: PackView, text: Matcher, ruleId: string): Route[] {
  const at = view.rules.findIndex(({ id }) => id === ruleId);
  return at < 0 ? [] : view.rules.slice(at + 1).filter(({ after }) => after === undefined).flatMap((rule) => placeOfRule(view, text, rule) ?? []);
}

/** Where a text goes by rules and patterns. `unsure` says what they left open. */
export function routeByData(view: PackView, text: Matcher): Route {
  const byRule = routeByRule(view, text) ?? routeByRule(view, text, 'rules');
  if (byRule) return byRule;
  const byPatterns = routeByPatterns(view, text);
  return byPatterns.action ? byPatterns : (routeByRule(view, text, 'patterns') ?? byPatterns);
}

function routeByPatterns(view: PackView, text: Matcher): Route {
  const agents = score(view.agents, (agent) => agent.routing, text);
  if (!agents.top || agents.confidence < CONFIDENCE_THRESHOLD) return { decidedBy: 'none', confidence: agents.confidence, unsure: 'agent' };
  const within = routeWithin(view, agents.top, text);
  return { agent: agents.top, ...within, decidedBy: 'score', confidence: Math.round(agents.confidence * within.confidence * 1000) / 1000 };
}

/** The action of an agent that reads and that the patterns of the actions point to most, when they point to one. */
export function readWithin(view: PackView, agent: AgentView, text: Matcher): { readonly action: ActionDef; readonly confidence: number } | undefined {
  const reads = actionsOf(view, agent.subAgents.flatMap(({ actions }) => actions)).filter((action) => action.access === 'read');
  const found = score(reads, (action) => view.tools.get(action.id)?.routing, text);
  return found.top ? { action: found.top, confidence: found.confidence } : undefined;
}

/** The actions a route leaves to choose from: those of its sub-agent, or else of the whole agent. Each once: several sub-agents may hold the same one, and a model gateway takes no tool twice. */
export function actionsFor(view: PackView, { agent, subAgent }: Pick<Route, 'agent' | 'subAgent'>): ActionDef[] {
  return actionsOf(view, [...new Set(subAgent?.actions ?? agent?.subAgents.flatMap(({ actions }) => actions) ?? [])]);
}

/** The first action of a sub-agent, or of the agent: what the previous platform fell back to. Only ever a read. */
export function firstRead(view: PackView, route: Route): ActionDef | undefined {
  const pool = route.subAgent ? route.subAgent.actions : (route.agent?.subAgents.flatMap(({ actions }) => actions) ?? []);
  const [first] = actionsOf(view, pool);
  return first?.access === 'read' ? first : undefined;
}

export function traceOf(route: Route, outcome: TurnRouteTrace['outcome'], askedSlot?: string): TurnRouteTrace {
  return {
    ...(route.agent ? { agent: route.agent.id } : {}), ...(route.subAgent ? { subAgent: route.subAgent.id } : {}), ...(route.action ? { action: route.action.id } : {}),
    decidedBy: route.decidedBy, ...(route.ruleId ? { ruleId: route.ruleId } : {}), confidence: route.confidence, outcome, ...(askedSlot ? { askedSlot } : {}),
  };
}
