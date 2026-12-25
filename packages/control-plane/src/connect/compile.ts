/**
 * From a draft to the configuration it stands for: a connection, bindings, the tenant's own actions
 * in the overlay of its pack, the rules that let them run, and how the assistant presents itself.
 * The same function serves the check, the sandbox and the request for approval, so what is tried is
 * what is approved. It decides nothing alone: it reports what a person still has to settle, and
 * what it writes is checked again by the module it belongs to. Decisions 0068 and 0069.
 */
import type { ImportedField, ImportedOperation } from '@ameen/action-gateway';
import type { ActionBinding, ConnectorDef, JsonObject, JsonValue, MappingRule } from '@ameen/kernel';
import { personalKindOfField } from '@ameen/model-gateway';
import { ADDED_PREFIX, OVERLAY_FORMAT, patternProblem, type ActionDoc, type LoadedPack, type Overlay, type SlotDoc } from '@ameen/packs';
import type { RuleSet } from '@ameen/policy';
import { listOf } from '../bundle/part.js';
import { CUSTOMER_SLOT, isPersonal, isSecret, namesCustomer, riskOf } from './classify.js';
import { plain, type Choice, type Connection, type Draft, type InputChoice } from './draft.js';
import { isResultName, resultPlan, type ResultPlan } from './results.js';

/** Something a person has to settle first. Codes, worded by whoever shows them. */
export interface Problem {
  readonly code: string;
  readonly operation?: string;
  readonly field?: string;
}

/** The parts a draft can change, as the control plane collects them. */
export const TOUCHED = ['connectors', 'policies', 'bindings', 'channel', 'overlays'] as const;
export type TouchedPart = (typeof TOUCHED)[number];
export type State = Readonly<Record<TouchedPart, JsonValue>>;

export interface CompiledAction {
  readonly operation: string;
  readonly id: string;
  readonly definition: ActionDoc;
  readonly binding: ActionBinding;
}

export interface Compiled {
  readonly problems: readonly Problem[];
  readonly connector: ConnectorDef | null;
  readonly actions: readonly CompiledAction[];
  /** What each part would be. A part that stays as it is is as it was given. */
  readonly wanted: State;
}

type Tell = (code: string, field?: string) => void;
const MAX_SHOWN = 60;
const PHRASE = /^[\p{L}\p{N}][\p{L}\p{N}' ]{2,79}$/u;
/** As the settings of the web channel take it. */
const BRAND_NAME = /^[^\p{C}\p{Zl}\p{Zp}]{1,60}$/u;
const SLOT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const VALUE = /^[\p{L}\p{N}][\p{L}\p{N} _.:+/-]{0,127}$/u;
const RISKS = ['low', 'medium', 'high', 'critical'] as const;
const single = (field: ImportedField): boolean => field.type === 'string';

/** What customers say, as a pattern: these words, one after the other. Messages are compared in small letters with one space between words. Anything freer costs so much time that few of them would fit. */
export function patternOf(phrase: string): string {
  const words = phrase.normalize('NFKC').toLowerCase().trim().split(/ +/);
  const edge = (word: string, at: 'start' | 'end'): string => (/[A-Za-z0-9]/.test(word.at(at === 'start' ? 0 : -1) ?? '') ? '\\b' : '');
  return `${edge(words[0] ?? '', 'start')}${words.join(' ')}${edge(words.at(-1) ?? '', 'end')}`;
}

function promptsOf({ prompts }: InputChoice, pack: LoadedPack): Record<string, string> {
  return Object.fromEntries(Object.entries(prompts).filter(([locale]) => pack.content.manifest.locales.includes(locale)));
}

function slotOf(field: ImportedField, choice: InputChoice, pack: LoadedPack, tell: Tell): SlotDoc {
  const prompt = promptsOf(choice, pack);
  const { defaultLocale } = pack.content.manifest;
  if (prompt[defaultLocale] === undefined) tell('prompt_missing', field.pointer);
  const values = field.values?.every((value) => VALUE.test(value)) ? field.values : undefined;
  return {
    name: choice.name, type: field.type === 'enum' && !values ? 'string' : field.type, required: field.required,
    // Worded by the tenant's own people: nothing a document says about a field is handed to a model.
    description: prompt[defaultLocale] ?? choice.name, prompt,
    ...(values ? { values: [...values] } : {}), ...(field.minimum === undefined ? {} : { minimum: field.minimum }), ...(field.maximum === undefined ? {} : { maximum: field.maximum }),
  };
}

interface Inputs {
  readonly slots: readonly SlotDoc[];
  readonly mapping: readonly MappingRule[];
  readonly bound: boolean;
}

/** One input as the action takes it. Whatever could name a customer is the verified one or nothing. */
function readInput(field: ImportedField, choice: InputChoice, operation: ImportedOperation, pack: LoadedPack, tell: Tell): { readonly slot?: SlotDoc; readonly rule?: MappingRule } {
  const { pointer, name } = field;
  if (choice.use === 'leave_out') return field.required ? (tell('input_needed', pointer), {}) : {};
  if (choice.use === 'customer') {
    if (!single(field) && !/^\/(path|query)\//.test(operation.rest ? pointer : '')) tell('customer_not_text', pointer);
    return { rule: { to: pointer, from: `/${CUSTOMER_SLOT}` } };
  }
  if (choice.use === 'fixed') {
    if (namesCustomer(name) || personalKindOfField(name) !== undefined) tell('fixed_is_personal', pointer);
    if (choice.value === undefined || choice.value === '') return (tell('fixed_missing', pointer), {});
    return { rule: { to: pointer, value: choice.value } };
  }
  if (namesCustomer(name) || namesCustomer(choice.name)) tell('customer_is_asked', pointer);
  if (isSecret(name)) tell('secret_is_asked', pointer);
  if (!SLOT.test(choice.name) || choice.name === CUSTOMER_SLOT || choice.name === 'signals') tell('slot_name', pointer);
  return { slot: slotOf(field, choice, pack, tell), rule: { to: pointer, from: `/${choice.name}` } };
}

function inputsOf(operation: ImportedOperation, choice: Choice, pack: LoadedPack, tell: Tell): Inputs {
  const [slots, mapping]: [SlotDoc[], MappingRule[]] = [[], []];
  let bound = false;
  for (const field of operation.inputs) {
    const chosen = choice.inputs[field.pointer];
    if (!chosen) {
      if (field.required) tell('input_needed', field.pointer);
      continue;
    }
    const { slot, rule } = readInput(field, chosen, operation, pack, tell);
    if (rule) mapping.push(rule);
    if (chosen.use === 'customer') bound = true;
    if (slot && slots.some(({ name }) => name === slot.name)) tell('name_twice', field.pointer);
    if (slot) slots.push(slot);
  }
  if (bound) slots.unshift({ name: CUSTOMER_SLOT, type: 'string', required: true, description: 'The customer who signed in. Set by the platform.', bind: 'customer.id' });
  return { slots, mapping, bound };
}

/** What may be shown of an answer, and to whom. */
function checkResults(choice: Choice, bound: boolean, tell: Tell): ResultPlan {
  const shown = Object.entries(choice.results).filter(([, { use }]) => use !== 'leave_out');
  if (shown.length === 0 && choice.access === 'read') tell('nothing_shown');
  if (shown.length > MAX_SHOWN) tell('too_much_shown');
  for (const [pointer, { name, use, personal }] of shown) {
    const field = pointer.split('/').filter((token) => token !== '*').at(-1) ?? '';
    if (!isResultName(name)) tell('result_name', pointer);
    if (isSecret(field)) tell('secret_is_shown', pointer);
    // Without a customer nobody knows whose data it is, so an answer for anybody holds none.
    if (choice.open && (personal || use === 'mask')) tell('open_shows_personal', pointer);
  }
  if (choice.open ? choice.access === 'write' : !bound) tell(choice.access === 'write' ? 'write_needs_customer' : 'read_needs_customer');
  const plan = resultPlan(choice.results);
  for (const name of plan.twice) tell('name_twice', name);
  return plan;
}

function checkChoice(operation: ImportedOperation, choice: Choice, pack: LoadedPack, tell: Tell): void {
  const { manifest, agents } = pack.content;
  if (!choice.reviewed) tell('not_reviewed');
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(choice.action)) tell('action_name');
  if (!choice.titles[manifest.defaultLocale]) tell('title_missing');
  if (operation.access === 'read' && choice.access === 'write') tell('read_called_write');
  if (operation.rest?.method === 'GET' && choice.access === 'write') tell('get_cannot_change');
  if (choice.access === 'write' && RISKS.indexOf(choice.risk) < RISKS.indexOf('medium')) tell('write_low_risk');
  const agent = agents.find(({ id }) => id === choice.agent);
  if (!agent?.subAgents.some(({ id }) => id === choice.subAgent)) tell('agent_missing');
  else if (choice.access === 'write' && agent.ceiling !== 'L3') tell('agent_only_reads');
  if (choice.phrases.length === 0) tell('phrase_missing');
  for (const phrase of choice.phrases) if (!PHRASE.test(phrase) || patternProblem(patternOf(phrase)) !== undefined) tell('phrase_unusable', phrase);
}

function definitionOf(choice: Choice, id: string, inputs: Inputs, results: ResultPlan, pack: LoadedPack): ActionDoc {
  const { locales, defaultLocale } = pack.content.manifest;
  const titles = Object.fromEntries(Object.entries(choice.titles).filter(([locale]) => locales.includes(locale)));
  const write = choice.access === 'write';
  const shown = Object.values(choice.results).filter(({ use }) => use !== 'leave_out');
  const personal = new Set(shown.filter((one) => one.personal || one.use === 'mask').map(({ name }) => name));
  const open = [...new Set(shown.map(({ name }) => name))].filter((name) => !personal.has(name));
  return {
    id, title: titles, description: `${write ? 'Changes something in the business\'s own system' : 'Looks something up in the business\'s own system'}: ${titles[defaultLocale] ?? choice.action}.`,
    access: choice.access, riskTier: choice.risk, minStrategyLevel: write ? 'L3' : 'L1', maxAutonomy: 'L3', slots: [...inputs.slots], confirmation: write ? 'always' : 'never',
    resultMasking: [...results.masks], dataClassification: choice.open ? 'public' : 'personal', idempotent: !write, resultSchema: results.schema,
    ...(personal.size > 0 ? { personalFields: [...personal] } : {}), ...(open.length > 0 ? { plainFields: open } : {}),
  } as ActionDoc;
}

function actionOf(operation: ImportedOperation, choice: Choice, where: Connection, pack: LoadedPack, tell: Tell): CompiledAction {
  checkChoice(operation, choice, pack, tell);
  const inputs = inputsOf(operation, choice, pack, tell);
  const results = checkResults(choice, inputs.bound, tell);
  // Who gives a phone number or an e-mail address asks about a person, whatever comes back is called.
  if (choice.open) for (const { name, pointer } of operation.inputs) if (choice.inputs[pointer]?.use === 'ask' && personalKindOfField(name) !== undefined) tell('open_asks_personal', pointer);
  const id = `${ADDED_PREFIX}${choice.action}`;
  return {
    operation: operation.name, id, definition: definitionOf(choice, id, inputs, results, pack),
    binding: {
      actionId: id, version: '1', source: 'tenant', target: { kind: where.kind === 'mcp' ? 'mcp' : 'connector', ref: where.id, operation: operation.name },
      argumentMapping: inputs.mapping, resultMapping: results.mapping, approval: { state: 'pending' }, secrets: {}, settings: {},
    },
  };
}

/** What the connection may do for this operation. */
function permitted({ rest, tool, idempotency }: ImportedOperation, { access }: Choice): JsonObject {
  if (rest) return { method: rest.method, path: rest.path, access, ...(rest.headers.length > 0 ? { headers: [...rest.headers] } : {}), ...(idempotency === undefined || access === 'read' ? {} : { idempotencyHeader: idempotency.toLowerCase() }) };
  return { access, digest: tool?.digest ?? '', ...(idempotency === undefined || access === 'read' ? {} : { idempotencyArgument: idempotency }) };
}

const PLACE = { rest: 'operations', mcp: 'tools' } as const;
const settingsOf = (value: JsonObject | undefined, place: string): Record<string, JsonValue> => ({ ...((value?.['settings'] as JsonObject | undefined)?.[place] as JsonObject | undefined) });

/** The connection with the operations given to it, and those that are approved on it already. */
export function connectorOf(where: Connection, operations: readonly (readonly [ImportedOperation, Choice])[], now: JsonObject | undefined): ConnectorDef {
  const place = PLACE[where.kind];
  const { auth, credentialRef, id, kind, displayName, region, location } = where;
  return {
    id, kind, displayName, region: region as ConnectorDef['region'], location, ...(credentialRef === undefined ? {} : { credentialRef: credentialRef as NonNullable<ConnectorDef['credentialRef']> }), readOnly: false, enabled: true,
    settings: plain({ ...(auth ? { auth } : {}), [place]: { ...settingsOf(now, place), ...Object.fromEntries(operations.map(([operation, choice]) => [operation.name, permitted(operation, choice)])) } }) as JsonObject,
  };
}

const byId = (list: JsonValue, key: string, id: string): JsonObject | undefined => listOf(list).find((item) => item[key] === id);
const replaced = (list: JsonValue, key: string, items: readonly JsonObject[]): JsonValue => [...listOf(list).filter((item) => !items.some((one) => one[key] === item[key])), ...items].sort((a, b) => (String(a[key]) < String(b[key]) ? -1 : 1));
const itemOf = (id: string, value: unknown): JsonObject => ({ id, value: plain(value), state: 'approved' });

/** The rule set in force, or the pack's for a tenant without one, with a rule for each action: a read may run, a change is confirmed. */
function rulesWith(current: JsonValue, pack: LoadedPack, actions: readonly CompiledAction[], versionOf: (value: unknown) => string): JsonValue {
  const base = (current ?? pack.content.rules ?? null) as RuleSet | null;
  if (base === null) return current;
  const rules = actions.map(({ id, definition }) => ({ id: `own-${id.slice(ADDED_PREFIX.length).replace(/_/g, '-')}`, when: { field: 'action.id', op: 'eq', value: id }, effect: definition.access === 'read' ? 'allow' : 'confirm' }));
  const next = { ...base, rules: [...base.rules.filter(({ id }) => !rules.some((rule) => rule.id === id)), ...rules] };
  // The same rules under another version would be a change of nothing.
  const same = current !== null && JSON.stringify(plain(rules)) === JSON.stringify(rules.map(({ id }) => plain(base.rules.find((rule) => rule.id === id) ?? null)));
  return same ? current : (plain({ ...next, version: `own-${versionOf(next.rules)}` }));
}

function overlayWith(current: JsonObject | undefined, draft: Draft, pack: LoadedPack, actions: readonly CompiledAction[], versionOf: (value: unknown) => string): JsonObject {
  const base = (current ?? { format: OVERLAY_FORMAT, pack: pack.id, packVersion: pack.version }) as unknown as Overlay;
  const own = (id: string): string => `own-${id.slice(ADDED_PREFIX.length).replace(/_/g, '-')}-`;
  const add = [...(base.actions?.add ?? []).filter(({ action }) => !actions.some(({ id }) => id === action.id)), ...actions.map(({ operation, definition }) => ({ agent: draft.choices[operation]?.agent ?? '', subAgent: draft.choices[operation]?.subAgent ?? '', action: definition }))];
  const routing = [
    ...(base.routing ?? []).filter(({ id }) => !actions.some((action) => id.startsWith(own(action.id)) && /^\d+$/.test(id.slice(own(action.id).length)))),
    ...actions.flatMap(({ operation, id }) => (draft.choices[operation]?.phrases ?? []).map((phrase, index) => ({ id: `${own(id)}${index + 1}`, reason: `The business said that customers ask for ${id} like this.`, all: [patternOf(phrase)], agent: draft.choices[operation]?.agent ?? '', subAgent: draft.choices[operation]?.subAgent ?? '', action: id }))),
  ];
  const notices = Object.entries(draft.notices).filter(([locale]) => pack.content.manifest.locales.includes(locale)).map(([locale, text]) => ({ version: `own-${versionOf([locale, text])}`, locale, text, show: 'conversation_start' as const }));
  const disclosures = [...(base.disclosures ?? []).filter(({ locale, version }) => !(version.startsWith('own-') && notices.some((one) => one.locale === locale))), ...notices];
  return plain({ ...base, ...(add.length > 0 ? { actions: { ...base.actions, add } } : {}), ...(routing.length > 0 ? { routing } : {}), ...(disclosures.length > 0 ? { disclosures } : {}) }) as JsonObject;
}

function checkPlace(where: Connection, state: State, actions: readonly CompiledAction[], operations: ReadonlyMap<string, ImportedOperation>, problems: Problem[]): void {
  const active = byId(state.connectors, 'id', where.id)?.['value'] as JsonObject | undefined;
  const parts = (value: JsonObject): string => JSON.stringify([value['kind'], value['location'], value['region'], value['credentialRef'] ?? null, plain((value['settings'] as JsonObject | undefined)?.['auth'] ?? (value['auth'] ?? null))]);
  // Another address under a name in use would lead what runs today to another system.
  if (active && parts(active) !== parts(plain(where) as JsonObject)) problems.push({ code: 'connection_differs' });
  const bound = listOf(state.bindings).map((item) => item['value'] as unknown as ActionBinding);
  for (const { id, operation } of actions) {
    const taken = bound.find(({ actionId }) => actionId === id);
    if (taken && (taken.target.ref !== where.id || taken.target.operation !== operation)) problems.push({ code: 'action_taken', operation });
    const now = settingsOf(active, PLACE[where.kind])[operation] as JsonObject | undefined;
    const next = operations.get(operation);
    const used = bound.some(({ actionId, target }) => target.ref === where.id && target.operation === operation && actionId !== id);
    if (used && next?.rest && (now?.['method'] !== next.rest.method || now['path'] !== next.rest.path)) problems.push({ code: 'operation_taken', operation });
  }
}

export interface CompileInput {
  readonly draft: Draft;
  readonly pack: LoadedPack;
  readonly state: State;
  /** A short name for a content: the same for the same. */
  readonly versionOf: (value: unknown) => string;
}

export function compileDraft({ draft, pack, state, versionOf }: CompileInput): Compiled {
  const problems: Problem[] = [];
  const operations = new Map((draft.source?.operations ?? []).map((operation) => [operation.name, operation]));
  const chosen = Object.entries(draft.choices).filter(([, { use }]) => use).flatMap(([name, choice]): (readonly [ImportedOperation, Choice])[] => {
    const operation = operations.get(name);
    if (!operation) problems.push({ code: 'operation_gone', operation: name });
    return operation ? [[operation, choice]] : [];
  });
  const { connection, brand } = draft;
  if (brand && (!BRAND_NAME.test(brand.name) || (brand.color !== undefined && !/^#[0-9a-f]{6}$/i.test(brand.color)))) problems.push({ code: 'brand_unusable' });
  if (!connection) problems.push({ code: 'connection_missing' });
  if (chosen.length === 0) problems.push({ code: 'no_operation' });
  const actions = connection ? chosen.map(([operation, choice]) => actionOf(operation, choice, connection, pack, (code, field) => void problems.push({ code, operation: operation.name, ...(field === undefined ? {} : { field }) }))) : [];
  for (const { id, operation } of actions) if (actions.some((other) => other.id === id && other.operation !== operation)) problems.push({ code: 'action_taken', operation });
  if (connection) checkPlace(connection, state, actions, operations, problems);
  const now = connection ? (byId(state.connectors, 'id', connection.id)?.['value'] as JsonObject | undefined) : undefined;
  const connector = connection ? connectorOf(connection, chosen, now) : null;
  const channel = state.channel as { readonly web: JsonObject };
  return {
    problems, connector, actions,
    wanted: {
      connectors: connector ? replaced(state.connectors, 'id', [itemOf(connector.id, connector)]) : state.connectors,
      bindings: replaced(state.bindings, 'id', actions.map(({ id, binding }) => itemOf(id, binding))),
      policies: actions.length > 0 ? rulesWith(state.policies, pack, actions, versionOf) : state.policies,
      overlays: replaced(state.overlays, 'pack', [overlayWith(byId(state.overlays, 'pack', pack.id), draft, pack, actions, versionOf)]),
      channel: brand ? (plain({ ...channel, web: { ...channel.web, brand: { name: brand.name.trim(), ...(brand.color === undefined ? {} : { color: brand.color.toLowerCase() }) } } })) : state.channel,
    },
  };
}

/** Which of the suggestions of the import a person went below or against, for the second person. */
export function departures(operation: ImportedOperation, choice: Choice): readonly string[] {
  return [
    ...(operation.access !== 'read' && choice.access === 'read' ? ['called_a_read'] : []),
    ...(choice.access === 'write' && RISKS.indexOf(choice.risk) < RISKS.indexOf(riskOf({ ...operation, access: 'write' })) ? ['lower_risk'] : []),
    ...(choice.access === 'write' && operation.idempotency === undefined && !operation.rest ? ['no_idempotency_key'] : []),
    ...Object.entries(choice.results).filter(([pointer, { use, personal }]) => use === 'show' && !personal && isPersonal(pointer.split('/').filter((token) => token !== '*').at(-1) ?? '')).map(([pointer]) => `called_plain:${pointer}`),
    ...(choice.open ? ['for_anybody'] : []),
  ];
}
