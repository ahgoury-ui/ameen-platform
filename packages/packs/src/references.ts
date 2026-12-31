/**
 * What the parts of a pack say about each other. Run on a pack when it is loaded, and again on
 * the result when a tenant's overlay is put over it: an overlay is good when the whole is.
 */
import { autonomyRank, isPlainObject, type JsonValue } from './kernel.js';
import type { PackContent } from './content.js';
import { checkCases, checkSet, type Names } from './evals.js';
import { ADDED_PREFIX, type ActionDoc, type ConnectionDoc, type SlotDoc } from './format.js';
import { covers, meets, tokensOf, valuesAt, walkFields, type Path } from './pointer.js';
import type { Issues } from './schema.js';
import { checkFormat, checkWorkflows } from './workflows.js';

/** The one data class that belongs to nobody. */
const PUBLIC = 'public';
const path = (pointer: string): Path => tokensOf(pointer) ?? [];
const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function unique(values: readonly string[], what: string, issues: Issues): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) issues.add(what, `${value} is used twice`);
    seen.add(value);
  }
}

function checkTexts(content: PackContent, issues: Issues): void {
  const { manifest } = content;
  const { locales, defaultLocale } = manifest;
  if (!locales.includes(defaultLocale)) issues.add('pack.json.defaultLocale', 'is not among the locales');
  unique(locales, 'pack.json.locales', issues);
  // Consent is recorded by version and locale, so the two must name one text.
  unique(manifest.disclosures.map(({ version, locale }) => `${version}/${locale}`), 'disclosures', issues);
  for (const wanted of locales) if (!manifest.disclosures.some(({ locale, show }) => locale === wanted && show === 'conversation_start')) issues.add('pack.json.disclosures', `has no text for ${wanted} at the start of a conversation`);
  for (const { locale } of manifest.disclosures) if (!locales.includes(locale)) issues.add('disclosures', `has a text in ${locale}, which is not a locale of the pack`);
  const texts: [string, Readonly<Record<string, string>> | undefined][] = [
    ['pack.json.displayName', manifest.displayName],
    ...manifest.rulebook.map(({ id, text }): [string, Record<string, string>] => [`rulebook ${id}`, text]),
    ...content.actions.flatMap((action): [string, Readonly<Record<string, string>> | undefined][] => [[`${action.id} title`, action.title], ...action.slots.map((slot): [string, Readonly<Record<string, string>> | undefined] => [`${action.id} slot ${slot.name} prompt`, slot.prompt])]),
    ...content.agents.flatMap((agent): [string, Record<string, string>][] => [[`${agent.id} displayName`, agent.displayName], ...agent.subAgents.map((sub): [string, Record<string, string>] => [`${agent.id}/${sub.id} displayName`, sub.displayName])]),
    ...content.workflows.flatMap((flow): [string, Readonly<Record<string, string>> | undefined][] => [[`workflow ${flow.id} title`, flow.title], ...flow.steps.map((step): [string, Readonly<Record<string, string>> | undefined] => [`workflow ${flow.id} step ${step.id} text`, step.text])]),
  ];
  for (const [where, text] of texts) {
    if (text === undefined) continue;
    if (!Object.hasOwn(text, defaultLocale)) issues.add(where, `has no text in the default locale ${defaultLocale}`);
    for (const given of Object.keys(text)) if (!locales.includes(given)) issues.add(where, `has a text in ${given}, which is not a locale of the pack`);
  }
}

function checkSlots(action: ActionDoc, issues: Issues): void {
  unique(action.slots.map(({ name }) => name), `${action.id} slots`, issues);
  for (const slot of action.slots) {
    if (slot.required && !slot.bind && !slot.prompt) issues.add(`${action.id} slot ${slot.name}`, 'is required and has no prompt to ask for it');
  }
  for (const [name, hint] of Object.entries(action.slotHints ?? {})) {
    const slot = action.slots.find((known) => known.name === name);
    if (!slot) issues.add(`${action.id} slotHints`, `${name} is not a slot of the action`);
    else if (slot.bind) issues.add(`${action.id} slotHints`, `${name} is set by the gateway and never read from a text`);
    for (const { value, pattern } of hint.patterns ?? []) {
      if (value === undefined && !/\((?!\?)/.test(pattern.replace(/\\./g, ''))) issues.add(`${action.id} slotHints ${name}`, 'has a pattern with neither a value nor a group');
      if (value !== undefined && slot?.values && !slot.values.includes(value)) issues.add(`${action.id} slotHints ${name}`, `${value} is not a value of the slot`);
    }
  }
}

/** Only what a hook or demonstration data can answer, and for a write only with the pack's statement that it may. */
function checkBinding(content: PackContent, action: ActionDoc, hooks: ReadonlySet<string>, issues: Issues): void {
  const { binding } = action;
  if (!binding) return;
  const { kind, ref } = binding.target;
  if (kind === 'pack' && !hooks.has(ref ?? '')) issues.add(`${action.id} binding`, `names the hook ${ref ?? ''}, which is not registered for this pack`);
  if (kind === 'fixture' && !Object.hasOwn(content.fixtures, action.id)) issues.add(`${action.id} binding`, 'needs demonstration data, and there is none');
  if (action.access === 'write' && binding.approval?.state !== 'approved') issues.add(`${action.id} binding`, 'is for a write and does not say approval.state approved: it could never run');
}

function checkAction(content: PackContent, action: ActionDoc, issues: Issues): void {
  const [min, max] = [autonomyRank(action.minStrategyLevel), autonomyRank(action.maxAutonomy)];
  if (min > max) issues.add(action.id, 'can never run: minStrategyLevel is above maxAutonomy');
  if (action.access === 'write' && min < autonomyRank('L3')) issues.add(action.id, 'is a write and could be reached by a turn that only plans reads: minStrategyLevel must be L3');
  if (action.access === 'write' && action.idempotent) issues.add(action.id, 'is a write and is called idempotent, so it would be repeated');
  if (action.access === 'write' && action.riskTier !== 'low' && action.confirmation === 'never') issues.add(action.id, 'is a write above the lowest risk and never asks for confirmation');
  // Without a slot that the gateway fills, nothing says whose data it is, or a model would.
  if (action.dataClassification !== PUBLIC && !action.slots.some(({ bind }) => bind === 'customer.id')) issues.add(action.id, `is about a customer (dataClassification is not ${PUBLIC}) and has no slot bound to customer.id`);
  // Who is told is never a value somebody gave, and a notification is sent without a yes to it.
  if (action.notifies && (action.access !== 'write' || action.riskTier !== 'low' || !action.slots.some(({ bind }) => bind === 'customer.id'))) issues.add(action.id, 'notifies belongs to a write of the lowest risk with a slot bound to customer.id');
  // Beside a case nothing of the action happens: a value it asks the customer for would be lost, and a read has an answer to give.
  if (action.handsOver !== undefined && (action.access !== 'write' || action.notifies || action.slots.some(({ bind, required }) => required && bind === undefined))) issues.add(action.id, 'handsOver belongs to a write that asks the customer for nothing and is not marked with notifies');
  const { personalFields = [], plainFields = [], ui } = action;
  const personal = new Set(personalFields.map(plain));
  for (const name of plainFields) if (personal.has(plain(name))) issues.add(action.id, `${name} is called personal and plain`);
  if (ui && !content.manifest.components?.some(({ id, version }) => id === ui.component && version === ui.version)) issues.add(`${action.id} ui`, `${ui.component} ${ui.version} is not a component the pack declares`);
}

/** Demonstration data shows what an answer looks like: a mask that matches nothing in it is a typing mistake, and a field that must be masked is there without one. */
function checkResults(content: PackContent, action: ActionDoc, shipped: boolean, issues: Issues): void {
  const fixture = Object.hasOwn(content.fixtures, action.id) ? content.fixtures[action.id] : undefined;
  if (!fixture) return;
  const results: readonly JsonValue[] = [fixture.default, ...(fixture.cases ?? []).map(({ result }) => result)];
  const masks = action.resultMasking.map((mask) => path(mask.path));
  for (const [index, mask] of masks.entries()) if (shipped && !results.some((result) => valuesAt(result, mask).length > 0)) issues.add(`${action.id} resultMasking`, `${action.resultMasking[index]?.path ?? ''} is nowhere in the demonstration data`);
  const secret = new Set((content.manifest.maskedFields ?? []).map(plain));
  const open = new Set<string>();
  for (const result of results) walkFields(result, (at, name) => void (secret.has(plain(name)) && !masks.some((mask) => covers(mask, at)) && open.add(`/${at.map((token) => (/^\d+$/.test(token) ? '*' : token)).join('/')}`)));
  for (const at of open) issues.add(`${action.id} resultMasking`, `has no mask over ${at}`);
  for (const { when } of fixture.cases ?? []) for (const name of Object.keys(when)) if (!action.slots.some((slot) => slot.name === name)) issues.add(`fixture ${action.id}`, `${name} is not a slot of the action`);
}

function checkAgents(content: PackContent, actions: ReadonlyMap<string, ActionDoc>, shipped: boolean, issues: Issues): void {
  const ceiling = autonomyRank(content.manifest.autonomy.ceiling);
  const offered = new Set<string>();
  unique(content.agents.map(({ id }) => id), 'agents', issues);
  for (const agent of content.agents) {
    if (autonomyRank(agent.ceiling) > ceiling) issues.add(`agent ${agent.id}`, 'has a ceiling above the one of the pack');
    unique(agent.subAgents.map(({ id }) => id), `agent ${agent.id}`, issues);
    for (const sub of agent.subAgents) {
      unique(sub.actions, `${agent.id}/${sub.id}`, issues);
      for (const id of sub.actions) {
        const action = actions.get(id);
        offered.add(id);
        if (!action) issues.add(`${agent.id}/${sub.id}`, `names the action ${id}, which does not exist`);
        // A tenant may lower a ceiling until writes are out of reach. In a pack that is a mistake.
        else if (shipped && autonomyRank(action.minStrategyLevel) > autonomyRank(agent.ceiling)) issues.add(`${agent.id}/${sub.id}`, `can never run ${id}: it needs ${action.minStrategyLevel}`);
      }
    }
  }
  for (const id of actions.keys()) if (!offered.has(id)) issues.add(id, 'is offered by no agent');
}

function checkRouting(content: PackContent, names: Names, issues: Issues): void {
  unique(content.routing.map(({ id }) => id), 'routing.json', issues);
  for (const { id, agent, subAgent, action } of content.routing) {
    const at = `routing ${id}`;
    const subAgents = names.agents.get(agent);
    if (!subAgents) issues.add(at, `names the agent ${agent}, which does not exist`);
    else if (subAgent !== undefined && !subAgents.has(subAgent)) issues.add(at, `names the sub-agent ${subAgent}, which ${agent} does not have`);
    else if (action !== undefined && ![...subAgents].some(([name, actions]) => (subAgent === undefined || name === subAgent) && actions.includes(action))) issues.add(at, `names the action ${action}, which ${subAgent ?? agent} does not have`);
  }
}

function checkOptions(actions: ReadonlyMap<string, ActionDoc>, issues: Issues): void {
  for (const action of actions.values()) {
    for (const [name, { options }] of Object.entries(action.slotHints ?? {})) {
      const source = options && actions.get(options.action);
      if (options && !source) issues.add(`${action.id} slotHints ${name}`, `takes its choices from ${options.action}, which does not exist`);
      if (source && (source.access !== 'read' || source.slots.some((slot) => slot.required && !slot.bind))) issues.add(`${action.id} slotHints ${name}`, `takes its choices from ${source.id}, which is not a read that needs no answer`);
    }
  }
}

/**
 * A mask holds for the names it gives. So the mapping of a template says where each masked place
 * is filled from; and where a list or an object is copied whole, with the names the system gives
 * its fields, the template also masks those names.
 */
function checkTemplateMasks(binding: ConnectionDoc['bindings'][number], action: ActionDoc, at: string, issues: Issues): void {
  const rules = binding.resultMapping.flatMap((rule): { readonly to: string; readonly from: string | undefined }[] =>
    rule.each ? rule.each.map((inner) => ({ to: `${rule.to}/*${inner.to}`, from: inner.from === undefined ? undefined : `${rule.from ?? ''}/*${inner.from}` })) : [{ to: rule.to, from: rule.from }]);
  const own = (binding.resultMasking ?? []).map((mask) => path(mask.path));
  for (const mask of action.resultMasking.map((found) => path(found.path))) {
    const name = `/${mask.join('/')}`;
    const sources = rules.filter(({ to }) => meets(path(to), mask));
    if (sources.length === 0) issues.add(at, `does not say where ${name} comes from, which the action masks`);
    for (const { to, from } of sources) if (path(to).length < mask.length && !own.some((found) => from !== undefined && found.length > path(from).length && meets(path(from), found))) issues.add(at, `copies ${to} whole and has no resultMasking for what the system calls ${name}`);
  }
}

function checkConnections(content: PackContent, actions: ReadonlyMap<string, ActionDoc>, shipped: boolean, issues: Issues): void {
  unique(content.connections.map(({ id }) => id), 'connections', issues);
  for (const connection of content.connections) {
    unique(connection.bindings.map(({ actionId }) => actionId), `connection ${connection.id}`, issues);
    for (const binding of connection.bindings) {
      const { actionId, operation, argumentMapping } = binding;
      const at = `connection ${connection.id} ${actionId}`;
      const action = actions.get(actionId);
      const target = Object.hasOwn(connection.operations, operation) ? connection.operations[operation] : undefined;
      if (!action) issues.add(at, 'names an action that does not exist');
      if (!target) issues.add(at, `names the operation ${operation}, which does not exist`);
      else if (action?.access === 'read' && target.method !== 'GET') issues.add(at, 'is a read on an operation that writes');
      // A tenant may add a mask and cannot change the template. The gateway applies its mask to whatever comes under that name.
      if (action && shipped) checkTemplateMasks(binding, action, at, issues);
      for (const { from } of argumentMapping) if (action && from !== undefined && !action.slots.some((slot: SlotDoc) => slot.name === path(from)[0])) issues.add(at, `reads ${from}, which is not a slot of the action`);
    }
  }
}

/** Action ids that a rule set names, whatever else it says: the policy module checks the rest. */
function checkRules(content: PackContent, actions: ReadonlyMap<string, ActionDoc>, issues: Issues): void {
  const known = (id: string): boolean => (id.endsWith('*') ? [...actions.keys()].some((name) => name.startsWith(id.slice(0, -1))) : actions.has(id));
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isPlainObject(value)) return;
    if (value['field'] === 'action.id') {
      const given: readonly unknown[] = Array.isArray(value['value']) ? value['value'] : [value['value']];
      const suffix = value['op'] === 'starts_with' ? '*' : '';
      if (['eq', 'in', 'starts_with'].includes(String(value['op']))) for (const id of given) if (!known(`${String(id)}${suffix}`)) issues.add('rules.json', `names the action ${String(id)}, which does not exist`);
    }
    if (Array.isArray(value['actions'])) for (const id of value['actions'] as unknown[]) if (!known(String(id))) issues.add('rules.json', `names the action ${String(id)}, which does not exist`);
    Object.values(value).forEach(visit);
  };
  visit(content.rules);
}

export interface CheckOptions {
  /** Names of the hooks registered for the pack. */
  readonly hooks: ReadonlySet<string>;
  /** For the pack as it is shipped: its evaluation sets are checked, and its masks against its demonstration data and its connection templates. */
  readonly shipped: boolean;
}

/** Everything the parts of the content say about each other that does not hold. */
export function checkReferences(content: PackContent, options: CheckOptions, issues: Issues): void {
  const actions = new Map(content.actions.map((action) => [action.id, action]));
  unique(content.actions.map(({ id }) => id), 'actions', issues);
  checkTexts(content, issues);
  for (const action of content.actions) {
    checkAction(content, action, issues);
    checkSlots(action, issues);
    checkBinding(content, action, options.hooks, issues);
    checkResults(content, action, options.shipped, issues);
  }
  for (const id of Object.keys(content.fixtures)) if (!actions.has(id)) issues.add('fixtures', `${id} is not an action`);
  const agents = new Map(content.agents.map((agent) => [agent.id, new Map(agent.subAgents.map((sub) => [sub.id, sub.actions]))]));
  const names: Names = { actions, agents, components: new Set(content.manifest.components?.map(({ id }) => id)) };
  checkAgents(content, actions, options.shipped, issues);
  checkRouting(content, names, issues);
  checkOptions(actions, issues);
  checkConnections(content, actions, options.shipped, issues);
  checkWorkflows(content, actions, issues);
  if (!options.shipped) return;
  checkFormat(content, issues);
  // Not for a tenant: a rule about an action it disabled decides nothing.
  checkRules(content, actions, issues);
  for (const id of actions.keys()) if (id.startsWith(ADDED_PREFIX)) issues.add(id, `may not start with ${ADDED_PREFIX}, which is for the actions of tenants`);
  unique(content.evals.map(({ id }) => id), 'pack.json.evals', issues);
  for (const set of content.evals) {
    checkSet(set, `pack.json.evals ${set.id}`, issues);
    checkCases(set, names, `evals/${set.id}.jsonl`, issues);
  }
}
