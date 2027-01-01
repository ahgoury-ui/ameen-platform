/**
 * What the tenant's packs and overlays say, read through the kernel's `PackRegistryPort` and put in
 * the shape the engine works with. The sections are the packs module's own format; this file reads
 * them tolerantly, and what is not there is simply not offered.
 */
import {
  AUTONOMY_LEVELS, ErrorCodes, PlatformError, autonomyCeiling, canonicalJson, cryptoRegistry,
  type ActionDef, type AutonomyLevel, type JsonObject, type JsonValue, type LocalizedText, type PackRegistryPort, type TenantScope,
} from '@ameen/kernel';
import { ownMoney, type OwnMoney } from './money.js';
import type { FlowView, StepView } from './runs/types.js';
import { isRecord } from './text.js';

export interface Hint {
  readonly patterns: readonly string[];
  readonly weight: number;
}

export interface SubAgentView {
  readonly id: string;
  readonly title: LocalizedText;
  readonly routing: Hint;
  readonly actions: readonly string[];
  /** What a request to it says is going on, in the pack's own words. */
  readonly signal?: string;
}

export interface AgentView {
  readonly id: string;
  readonly title: LocalizedText;
  readonly description: string;
  readonly ceiling: AutonomyLevel;
  readonly routing: Hint;
  readonly subAgents: readonly SubAgentView[];
  readonly signal?: string;
}

export interface RuleView {
  readonly id: string;
  readonly all: readonly string[];
  readonly none: readonly string[];
  readonly agent: string;
  readonly subAgent?: string;
  readonly action?: string;
  /** Asked only after all rules without this, or after the weighted patterns as well where they found no action. */
  readonly after?: 'rules' | 'patterns';
  /** What it places cannot wait: it goes to people also when nothing new is taken. */
  readonly urgent?: true;
}

export interface SlotHintView {
  readonly patterns: readonly { readonly pattern: string; readonly value?: string }[];
  readonly options?: { readonly action: string; readonly path: string };
}

export interface ToolView {
  readonly personalFields: readonly string[];
  readonly plainFields: readonly string[];
  readonly slotHints: Readonly<Record<string, SlotHintView>>;
  readonly ui?: { readonly component: string; readonly version: number };
  readonly routing?: Hint;
  /** What the amounts of the action are counted in. */
  readonly currency?: OwnMoney;
  /** It only tells the customer something. */
  readonly notifies?: boolean;
  /** It asks for a person: the queue here that takes it instead, where the tenant has queues. */
  readonly handsOver?: string;
}

export interface DisclosureView {
  readonly version: string;
  readonly locale: string;
  readonly text: string;
  readonly show: 'conversation_start' | 'every_answer';
}

export interface PackView {
  readonly agents: readonly AgentView[];
  readonly rules: readonly RuleView[];
  readonly tools: ReadonlyMap<string, ToolView>;
  readonly actions: ReadonlyMap<string, ActionDef>;
  /** The lowest ceiling the tenant's packs name. */
  readonly ceiling: AutonomyLevel;
  readonly disclosures: readonly DisclosureView[];
  /** Days, by what is kept. */
  readonly retention: Readonly<Record<string, number>>;
  readonly rulebook: readonly LocalizedText[];
  readonly flows: readonly FlowView[];
  /** Every pattern the engine can ask for: of rules, agents, sub-agents, actions and slot hints, each once. */
  readonly patterns: readonly string[];
  /** The agent and sub-agent that offer an action. */
  home(actionId: string): { readonly agent: AgentView; readonly subAgent: SubAgentView } | undefined;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const rows = (value: unknown): Readonly<Record<string, JsonValue>>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const localizedOf = (value: unknown): LocalizedText => (isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === 'string')) as LocalizedText : {});
const levelOf = (value: unknown): AutonomyLevel => ((AUTONOMY_LEVELS as readonly unknown[]).includes(value) ? (value as AutonomyLevel) : 'L0');

function hintOf(value: unknown): Hint {
  const hint = isRecord(value) ? value : {};
  return { patterns: texts(hint['patterns']), weight: typeof hint['weight'] === 'number' ? hint['weight'] : 1 };
}

function agentOf(row: Readonly<Record<string, JsonValue>>): AgentView {
  const signal = text(row['signal']);
  return {
    id: text(row['id']), title: localizedOf(row['displayName']), description: text(row['description']), ceiling: levelOf(row['ceiling']), routing: hintOf(row['routing']),
    subAgents: rows(row['subAgents']).map((sub) => ({ id: text(sub['id']), title: localizedOf(sub['displayName']), routing: hintOf(sub['routing']), actions: texts(sub['actions']), ...(text(sub['signal']) ? { signal: text(sub['signal']) } : {}) })),
    ...(signal ? { signal } : {}),
  };
}

function ruleOf(row: Readonly<Record<string, JsonValue>>): RuleView {
  const [subAgent, action] = [text(row['subAgent']), text(row['action'])];
  return { id: text(row['id']), all: texts(row['all']), none: texts(row['none']), agent: text(row['agent']), ...(subAgent ? { subAgent } : {}), ...(action ? { action } : {}), ...(row['after'] === 'rules' || row['after'] === 'patterns' ? { after: row['after'] } : {}), ...(row['urgent'] === true ? { urgent: true } : {}) };
}

/** A workflow that names how it is asked for leads to its first action. For whom a run of it begins is decided in `runs/talk.ts`. */
function ruleOfWorkflow(row: Readonly<Record<string, JsonValue>>, home: PackView['home']): RuleView[] {
  const patterns = texts(row['patterns']);
  const action = text(rows(row['steps']).find((step) => step['kind'] === 'action')?.['action']);
  const place = home(action);
  if (patterns.length === 0 || !place) return [];
  // One rule for each pattern: any of them asks for the workflow.
  return patterns.map((pattern, index) => ({ id: `workflow:${text(row['id'])}:${index}`, all: [pattern], none: [], agent: place.agent.id, subAgent: place.subAgent.id, action }));
}

/** A workflow as the pack has it. The loader checked it whole, so its steps are taken as they are. */
function flowOf(row: Readonly<Record<string, JsonValue>>): FlowView {
  const { hash, formatDigest } = cryptoRegistry;
  return { id: text(row['id']), pack: text(row['pack']), title: localizedOf(row['title']), start: text(row['start']), steps: rows(row['steps']) as unknown as readonly StepView[], digest: formatDigest(hash('sha-256', canonicalJson(row as JsonObject))) };
}

function toolOf(row: Readonly<Record<string, JsonValue>>): ToolView {
  const hints = isRecord(row['slotHints']) ? row['slotHints'] : {};
  const slotHints = Object.fromEntries(Object.entries(hints).filter(([, hint]) => isRecord(hint)).map(([slot, value]) => {
    const hint = value as Readonly<Record<string, JsonValue>>;
    const options = isRecord(hint['options']) ? { action: text(hint['options']['action']), path: text(hint['options']['path']) } : undefined;
    const patterns = rows(hint['patterns']).map((item) => ({ pattern: text(item['pattern']), ...(typeof item['value'] === 'string' ? { value: item['value'] } : {}) }));
    return [slot, { patterns, ...(options ? { options } : {}) }];
  }));
  const money = isRecord(row['currency']) && text(row['currency']['code']) !== '' ? row['currency'] : undefined;
  const currency = money && ownMoney({ code: text(money['code']), words: texts(money['words']), others: texts(money['others']) });
  const ui = isRecord(row['ui']) ? { component: text(row['ui']['component']), version: Number(row['ui']['version']) || 1 } : undefined;
  return { personalFields: texts(row['personalFields']), plainFields: texts(row['plainFields']), slotHints, ...(ui ? { ui } : {}), ...(currency ? { currency } : {}), ...(row['notifies'] === true ? { notifies: true } : {}), ...(text(row['handsOver']) ? { handsOver: text(row['handsOver']) } : {}), ...(row['routing'] === undefined ? {} : { routing: hintOf(row['routing']) }) };
}

function patternsOf(agents: readonly AgentView[], rules: readonly RuleView[], tools: ReadonlyMap<string, ToolView>): string[] {
  const all = new Set<string>();
  for (const rule of rules) for (const pattern of [...rule.all, ...rule.none]) all.add(pattern);
  for (const agent of agents) {
    for (const pattern of agent.routing.patterns) all.add(pattern);
    for (const sub of agent.subAgents) for (const pattern of sub.routing.patterns) all.add(pattern);
  }
  for (const tool of tools.values()) {
    for (const pattern of tool.routing?.patterns ?? []) all.add(pattern);
    for (const hint of Object.values(tool.slotHints)) for (const { pattern } of hint.patterns) all.add(pattern);
  }
  return [...all];
}

/** Everything the engine needs of the tenant's packs for one turn. Rejects with `unavailable` when the tenant has none that can be served. */
export async function loadPackView(packs: PackRegistryPort, scope: TenantScope): Promise<PackView> {
  const section = async (name: string): Promise<JsonValue | undefined> => (await packs.section(scope, name))?.content;
  const [actionList, agentRows, ruleRows, toolRows, workflowRows, disclosureRows, autonomy, retention, rulebook] = await Promise.all([
    packs.actions(scope), section('agents'), section('routing'), section('tools'), section('workflows'), section('disclosures'), section('autonomy'), section('retention'), section('rulebook'),
  ]);
  const agents = rows(agentRows).map(agentOf).filter(({ id }) => id !== '');
  if (agents.length === 0) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'runtime: the tenant has no pack with an agent');
  const actions = new Map(actionList.map((action) => [action.id, action]));
  const homes = new Map<string, { agent: AgentView; subAgent: SubAgentView }>();
  for (const agent of agents) for (const subAgent of agent.subAgents) for (const id of subAgent.actions) if (!homes.has(id) && actions.has(id)) homes.set(id, { agent, subAgent });
  const home: PackView['home'] = (actionId) => homes.get(actionId);
  const rules = [...rows(ruleRows).map(ruleOf), ...rows(workflowRows).flatMap((row) => ruleOfWorkflow(row, home))].filter((rule) => rule.all.length > 0 && agents.some(({ id }) => id === rule.agent));
  const tools = new Map(rows(toolRows).map((row) => [text(row['actionId']), toolOf(row)]));
  const retentionRules = isRecord(retention) && isRecord(retention['rules']) ? retention['rules'] : {};
  return {
    agents, rules, tools, actions, home,
    ceiling: autonomyCeiling(isRecord(autonomy) ? levelOf(autonomy['ceiling']) : 'L0'),
    disclosures: rows(disclosureRows).map((row) => ({ version: text(row['version']), locale: text(row['locale']), text: text(row['text']), show: row['show'] === 'every_answer' ? 'every_answer' as const : 'conversation_start' as const })).filter((row) => row.text !== ''),
    retention: Object.fromEntries(Object.entries(retentionRules).filter((entry): entry is [string, number] => typeof entry[1] === 'number')),
    rulebook: rows(rulebook).map((row) => localizedOf(row['text'])),
    flows: rows(workflowRows).map(flowOf),
    patterns: patternsOf(agents, rules, tools),
  };
}
