/**
 * Tenant overlays: what one tenant adds to a pack or makes stricter, without editing the pack. An
 * overlay cannot say anything that would loosen the pack: most of that cannot be written in its
 * format at all, and what can be (a level, a bound, a term) is compared with the pack's. The
 * result is checked as a whole, like a pack. Decision 0034.
 */
import { autonomyRank, deepFreeze, RISK_TIERS } from './kernel.js';
import type { PackContent } from './content.js';
import { ADDED_PREFIX, ADDED_WORKFLOW_PREFIX, action as actionSchema, disclosures, id, masks, retentionRules, routingRule, synonyms, workflowFile, type ActionDoc, type AgentDoc, type RoutingRule, type SlotDoc } from './format.js';
import { MAX_OVERLAY_COST, pattern } from './patterns.js';
import { checkReferences } from './references.js';
import { Issues, integer, limitSize, list, number, object, oneOf, record, refine, text, type Infer } from './schema.js';
import { checkWords } from './workflows.js';

export const OVERLAY_FORMAT = 1;
const SIZE = { values: 10_000, chars: 250_000 };

const level = oneOf(['L0', 'L1', 'L2', 'L3']);
const ACTION = /^[a-z][a-z0-9-]{0,47}\.[a-z][a-z0-9_]{0,63}$/;
const actionId = text(128, ACTION, 'an action id');
const slotChange = object({}, { required: oneOf([true]), minimum: number, maximum: number, values: list(text(128), 1, 100), pattern });
/** What an action is called, what it says it does and what it asks cannot be changed: a customer who confirms, and a model that chooses, go by it. */
const actionChange = object({}, {
  riskTier: oneOf(RISK_TIERS), confirmation: oneOf(['never', 'policy', 'always']), minStrategyLevel: level, maxAutonomy: level,
  timeoutMs: integer(100, 60_000), addMasks: masks, addPersonalFields: list(text(64), 1, 64), addPatterns: list(pattern, 1, 32), slots: record(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, slotChange, 64),
});
const added = refine(object({ agent: id, subAgent: id, action: actionSchema }), (value, path, issues) => {
  if (!value.action.id.startsWith(ADDED_PREFIX)) issues.add(`${path}.action.id`, `must start with ${ADDED_PREFIX}`);
  // What a tenant's action runs on is the tenant's binding, which a second person approves in the action gateway.
  if (value.action.binding) issues.add(`${path}.action.binding`, 'cannot be given here: the tenant binds the action itself');
});
const rule = refine(routingRule, (value, path, issues) => {
  if (value.locked) issues.add(`${path}.locked`, 'is for the rules of a pack');
  if (value.urgent) issues.add(`${path}.urgent`, 'is for the rules of a pack');
});

const workflow = refine(workflowFile, (value, path, issues) => {
  if (!value.id.startsWith(ADDED_WORKFLOW_PREFIX)) issues.add(`${path}.id`, `must start with ${ADDED_WORKFLOW_PREFIX}`);
  checkWords(value, issues);
});

export const overlayFile = object(
  { format: oneOf([OVERLAY_FORMAT]), pack: id, /** The version it was written against. */ packVersion: text(64) },
  {
    ceiling: level,
    agents: record(/^[a-z][a-z0-9-]{0,63}$/, object({}, { ceiling: level, addPatterns: list(pattern, 1, 32) }), 64),
    actions: object({}, { add: list(added, 1, 64), change: record(ACTION, actionChange, 200), disable: list(actionId, 1, 200) }),
    routing: list(rule, 1, 100), synonyms, disclosures, retention: object({ rules: retentionRules }),
    /** A workflow of the pack is not changed: it is taken away, and another stands in its place. */
    workflows: object({}, { add: list(workflow, 1, 32), disable: list(id, 1, 64) }),
  },
);
export type Overlay = Infer<typeof overlayFile>;
type ActionChange = Infer<typeof actionChange>;
type SlotChange = Infer<typeof slotChange>;

/** What an overlay is compared with, beside the pack. */
export interface OverlayLimits {
  /**
   * The action gateway's `limits.defaultTimeoutMs`: the time an action has for which the pack
   * names none. Without it an overlay cannot name a time for such an action.
   */
  readonly defaultTimeoutMs?: number;
}
const CONFIRMATIONS = ['never', 'policy', 'always'] as const;
/** Records that show what was done: a tenant may keep them longer, never shorter. Everything else may only be kept for a shorter time. */
const EVIDENCE: ReadonlySet<string> = new Set(['ledger', 'consent', 'requests']);
const tierRank = (tier: (typeof RISK_TIERS)[number]): number => RISK_TIERS.indexOf(tier);

/** Reports an overlay value that would loosen what the pack says. */
function stricter(holds: boolean, at: string, what: string, issues: Issues): void {
  if (!holds) issues.add(at, `${what} would loosen the pack`);
}

function changeSlot(slot: SlotDoc, change: SlotChange, at: string, issues: Issues): SlotDoc {
  const { minimum, maximum, values } = change;
  if (slot.bind) issues.add(at, 'is set by the gateway and cannot be changed');
  if (change.pattern !== undefined && slot.pattern !== undefined) issues.add(at, 'has a pattern of the pack, which cannot be replaced');
  stricter(minimum === undefined || slot.minimum === undefined || minimum >= slot.minimum, at, 'the lower bound', issues);
  stricter(maximum === undefined || slot.maximum === undefined || maximum <= slot.maximum, at, 'the upper bound', issues);
  stricter(values === undefined || values.every((value) => slot.values?.includes(value)), at, 'the list of values', issues);
  return { ...slot, ...change };
}

function changeAction(action: ActionDoc, change: ActionChange, limits: OverlayLimits, issues: Issues): ActionDoc {
  const at = `overlay ${action.id}`;
  const { addMasks = [], addPersonalFields = [], addPatterns = [], slots = {}, ...plain } = change;
  stricter(change.riskTier === undefined || tierRank(change.riskTier) >= tierRank(action.riskTier), at, 'the risk tier', issues);
  stricter(change.confirmation === undefined || CONFIRMATIONS.indexOf(change.confirmation) >= CONFIRMATIONS.indexOf(action.confirmation), at, 'the confirmation', issues);
  stricter(change.minStrategyLevel === undefined || autonomyRank(change.minStrategyLevel) >= autonomyRank(action.minStrategyLevel), at, 'the lowest strategy level', issues);
  stricter(change.maxAutonomy === undefined || autonomyRank(change.maxAutonomy) <= autonomyRank(action.maxAutonomy), at, 'the highest strategy level', issues);
  const time = action.timeoutMs ?? limits.defaultTimeoutMs;
  if (change.timeoutMs !== undefined && time === undefined) issues.add(at, 'has no time limit in the pack, and the usual one is not known here: a time limit cannot be compared');
  stricter(change.timeoutMs === undefined || time === undefined || change.timeoutMs <= time, at, 'the time limit', issues);
  for (const name of Object.keys(slots)) if (!action.slots.some((slot) => slot.name === name)) issues.add(at, `${name} is not a slot of the action`);
  const next = action.slots.map((slot) => (Object.hasOwn(slots, slot.name) ? changeSlot(slot, slots[slot.name] as SlotChange, `${at} slot ${slot.name}`, issues) : slot));
  const hints = Object.entries(action.slotHints ?? {}).map(([name, hint]) => {
    const values = next.find((slot) => slot.name === name)?.values;
    return [name, values && hint.patterns ? { ...hint, patterns: hint.patterns.filter(({ value }) => value === undefined || values.includes(value)) } : hint] as const;
  });
  const personal = new Set(addPersonalFields);
  const result: ActionDoc = {
    ...action, ...plain, slots: next,
    // Added, never replaced: of two rules on one place the action gateway keeps to the stricter.
    resultMasking: [...action.resultMasking, ...addMasks],
    ...(personal.size > 0 ? { personalFields: [...(action.personalFields ?? []), ...personal], plainFields: (action.plainFields ?? []).filter((name) => !personal.has(name)) } : {}),
    ...(addPatterns.length > 0 ? { routing: { weight: action.routing?.weight ?? 1, patterns: [...(action.routing?.patterns ?? []), ...addPatterns] } } : {}),
    ...(action.slotHints ? { slotHints: Object.fromEntries(hints) } : {}),
  };
  // A change is checked in its place: a bound may not fit the slot it was given to.
  actionSchema.check(result, at, issues);
  return result;
}

function changeAgent(agent: AgentDoc, overlay: Overlay, issues: Issues): AgentDoc {
  const change = overlay.agents && Object.hasOwn(overlay.agents, agent.id) ? overlay.agents[agent.id] : undefined;
  stricter(change?.ceiling === undefined || autonomyRank(change.ceiling) <= autonomyRank(agent.ceiling), `overlay agent ${agent.id}`, 'the ceiling', issues);
  const own = change?.ceiling ?? agent.ceiling;
  const ceiling = overlay.ceiling !== undefined && autonomyRank(overlay.ceiling) < autonomyRank(own) ? overlay.ceiling : own;
  const gone = new Set(overlay.actions?.disable);
  const subAgents = agent.subAgents.map((sub) => ({ ...sub, actions: [...sub.actions.filter((name) => !gone.has(name)), ...(overlay.actions?.add ?? []).filter((item) => item.agent === agent.id && item.subAgent === sub.id).map((item) => item.action.id)] }));
  return { ...agent, ceiling, subAgents, routing: { ...agent.routing, patterns: [...agent.routing.patterns, ...(change?.addPatterns ?? [])] } };
}

/** Takes disabled actions out of everything that names them. A route to one leads to its agent; a workflow that needs one goes as well. */
function withoutActions(content: PackContent, gone: ReadonlySet<string>): Pick<PackContent, 'routing' | 'workflows' | 'connections' | 'fixtures' | 'actions'> {
  const free = ({ action, ...rest }: RoutingRule): RoutingRule => (action === undefined || gone.has(action) ? rest : { ...rest, action });
  const hints = (action: ActionDoc): ActionDoc => ({
    ...action,
    ...(action.slotHints ? { slotHints: Object.fromEntries(Object.entries(action.slotHints).map(([name, { options, ...hint }]) => [name, options && !gone.has(options.action) ? { ...hint, options } : hint])) } : {}),
  });
  return {
    routing: content.routing.map(free),
    workflows: content.workflows.filter(({ steps }) => !steps.some(({ action }) => action !== undefined && gone.has(action))),
    connections: content.connections.map((connection) => ({ ...connection, bindings: connection.bindings.filter((binding) => !gone.has(binding.actionId)) })),
    fixtures: Object.fromEntries(Object.entries(content.fixtures).filter(([name]) => !gone.has(name))),
    actions: content.actions.filter((action) => !gone.has(action.id)).map(hints),
  };
}

function mergeRetention(content: PackContent, overlay: Overlay, issues: Issues): PackContent['manifest']['retention'] {
  const own = content.manifest.retention.rules;
  for (const [name, days] of Object.entries(overlay.retention?.rules ?? {})) {
    const before = Object.hasOwn(own, name) ? own[name] : undefined;
    // A kind the pack has no term for would look as if it were kept or removed by it.
    if (before === undefined) issues.add(`overlay retention ${name}`, 'is not a kind of record the pack has a term for');
    else stricter(EVIDENCE.has(name) ? days >= before : days <= before, `overlay retention ${name}`, 'the time', issues);
  }
  return { rules: { ...own, ...overlay.retention?.rules } };
}

function checkNames(content: PackContent, overlay: Overlay, issues: Issues): void {
  const known = new Set(content.actions.map((action) => action.id));
  const disabled = new Set(overlay.actions?.disable);
  for (const name of [...disabled, ...Object.keys(overlay.actions?.change ?? {})]) if (!known.has(name)) issues.add(`overlay ${name}`, 'is not an action of the pack');
  for (const name of Object.keys(overlay.actions?.change ?? {})) if (disabled.has(name)) issues.add(`overlay ${name}`, 'is changed and disabled');
  for (const name of overlay.workflows?.disable ?? []) if (!content.workflows.some((flow) => flow.id === name)) issues.add(`overlay workflow ${name}`, 'is not a workflow of the pack');
  for (const name of Object.keys(overlay.agents ?? {})) if (!content.agents.some((agent) => agent.id === name)) issues.add(`overlay agent ${name}`, 'is not an agent of the pack');
  for (const { agent, subAgent, action } of overlay.actions?.add ?? []) if (!content.agents.some((own) => own.id === agent && own.subAgents.some((sub) => sub.id === subAgent))) issues.add(`overlay ${action.id}`, `is given to ${agent}/${subAgent}, which does not exist`);
  stricter(overlay.ceiling === undefined || autonomyRank(overlay.ceiling) <= autonomyRank(content.manifest.autonomy.ceiling), 'overlay ceiling', 'it', issues);
}

/** Checks the form of an overlay, and what its patterns may cost. `validation_failed` for anything that is not one. */
export function readOverlay(value: unknown): Overlay {
  limitSize(value, 'the overlay', SIZE);
  const issues = new Issues(MAX_OVERLAY_COST);
  overlayFile.check(value, 'overlay', issues);
  issues.refuse('the overlay');
  return value as Overlay;
}

/** The pack with the tenant's overlay over it, checked as a whole. The pack is not changed. */
export function applyOverlay(content: PackContent, overlay: Overlay, hooks: ReadonlySet<string>, limits: OverlayLimits = {}): PackContent {
  const issues = new Issues();
  const { manifest } = content;
  if (overlay.pack !== manifest.id) issues.add('overlay.pack', `is ${overlay.pack}, and this is ${manifest.id}`);
  checkNames(content, overlay, issues);
  const rest = withoutActions(content, new Set(overlay.actions?.disable));
  const change = overlay.actions?.change ?? {};
  const actions = rest.actions.map((action) => (Object.hasOwn(change, action.id) ? changeAction(action, change[action.id] as ActionChange, limits, issues) : action));
  // The pack's locked rules first, then the tenant's, then the rest of the pack's.
  const routing = [...rest.routing.filter(({ locked }) => locked), ...(overlay.routing ?? []), ...rest.routing.filter(({ locked }) => !locked)];
  // The tenant's own come first: they were written for what the pack's do not fit.
  const workflows = [...(overlay.workflows?.add ?? []), ...rest.workflows.filter((flow) => !overlay.workflows?.disable?.includes(flow.id))];
  const merged: PackContent = {
    ...content, ...rest, routing, workflows, actions: [...actions, ...(overlay.actions?.add ?? []).map(({ action }) => action)],
    agents: content.agents.map((agent) => changeAgent(agent, overlay, issues)),
    manifest: { ...manifest, autonomy: { ceiling: overlay.ceiling ?? manifest.autonomy.ceiling }, disclosures: [...manifest.disclosures, ...(overlay.disclosures ?? [])], synonyms: [...(manifest.synonyms ?? []), ...(overlay.synonyms ?? [])], retention: mergeRetention(content, overlay, issues) },
  };
  checkReferences(merged, { hooks, shipped: false }, issues);
  issues.refuse(`the overlay for ${manifest.id}`);
  return deepFreeze(merged);
}
