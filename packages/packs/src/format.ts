/**
 * Pack formats 2 and 3: the files of a pack and what each may hold. Every object is closed. Parts that
 * the kernel already defines (actions, bindings, disclosures) keep the kernel's names and values,
 * so a loaded pack hands them on as they are. The format is described in docs/guides/packs.md.
 */
import { AUTONOMY_LEVELS, RISK_TIERS, resultSchemaProblem } from './kernel.js';
import { pattern } from './patterns.js';
import { isTemplate, pointer } from './pointer.js';
import { boolean, integer, json, jsonObject, list, number, object, oneOf, record, refine, text, type Infer, type Issues } from './schema.js';

/** What this platform writes. 3 has the steps of a workflow that take time or a person, decision 0122; a pack that uses none of them may stay at 2. */
export const PACK_FORMAT = 3;
export const PACK_FORMATS = [2, 3] as const;
/** What every action a tenant adds is called. A pack may not use it, so no version of a pack has an action of the same name. */
export const ADDED_PREFIX = 'custom.';
/** The same for the workflows of tenants. */
export const ADDED_WORKFLOW_PREFIX = 'x-';

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const NAME = /^[a-z][a-z0-9_-]{0,63}$/;
const ACTION_ID = /^[a-z][a-z0-9-]{0,47}\.[a-z][a-z0-9_]{0,63}$/;
const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const SLOT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}(-[0-9A-Za-z.]{1,32})?$/;

export const id = text(64, ID, 'an id of lowercase letters, digits and hyphens');
const name = text(64, NAME, 'a lowercase name');
const actionId = text(128, ACTION_ID, 'an action id such as orders.track');
const slotName = text(64, SLOT, 'a slot name of letters, digits and underscores');
const field = text(64, /^[\p{L}\p{N}_-]{1,64}$/u, 'the name of a field');
const word = text(32, /^\p{Ll}{2,32}$/u, 'one word in small letters');
const phrase = text(64, /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '-]*$/u, 'a word or a few words');
/** A code, a sign or a word for a currency, or two words. */
const moneyWord = text(64, /^[\p{L}\p{Sc}][\p{L}\p{M}\p{Sc}. ]*$/u, 'a code, a sign or a word for a currency');
/** Groups of words and phrases that ask for the same thing in a tenant's documents. */
export const synonyms = list(list(phrase, 2, 16), 1, 200);
const locale = text(35, LOCALE, 'a language tag');
const sentence = text(2000);
export const localized = record(LOCALE, sentence, 32);
/** A strategy level a pack may name. `L4` needs a customer's signed mandate, which no pack can give. */
const level = oneOf(['L0', 'L1', 'L2', 'L3'] as const satisfies readonly (typeof AUTONOMY_LEVELS)[number][]);

const patterns = list(pattern, 1, 64);
/** How strongly a query points at something: the number of patterns that match, times the weight. */
const hint = object({ patterns, weight: integer(1, 10) });

export const mask = refine(object({ path: pointer({ wildcard: true }), strategy: oneOf(['drop', 'redact', 'partial', 'hash']) }, { keepLast: integer(1, 8) }), (value, path, issues) => {
  if (value.keepLast !== undefined && value.strategy !== 'partial') issues.add(`${path}.keepLast`, 'belongs to the strategy partial');
});
export const masks = list(mask, 0, 128);

const SLOT_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'enum', 'amount'] as const;
export const slot = refine(
  object(
    { name: slotName, type: oneOf(SLOT_TYPES), required: boolean, description: sentence },
    { prompt: localized, values: list(text(128), 1, 100), pattern, minimum: number, maximum: number, classification: name, bind: oneOf(['customer.id']) },
  ),
  (value, path, issues) => {
    const numeric = value.type === 'number' || value.type === 'integer' || value.type === 'amount';
    if ((value.type === 'enum') !== (value.values !== undefined)) issues.add(`${path}.values`, 'belongs to the type enum, which needs it');
    if (!numeric && (value.minimum !== undefined || value.maximum !== undefined)) issues.add(path, 'bounds belong to a number');
    if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) issues.add(path, 'the lowest value is above the highest');
    if (value.bind && (value.type !== 'string' || !value.required)) issues.add(`${path}.bind`, 'belongs to a required slot of type string');
    if (value.bind && value.prompt) issues.add(`${path}.prompt`, 'is never asked: the gateway sets this slot');
  },
);

const source = { from: pointer({ root: true }), template: text(2048), value: json };
function checkSource(value: { readonly from?: string; readonly template?: string; readonly value?: unknown }, path: string, issues: Issues): void {
  if ([value.from, value.template, value.value].filter((part) => part !== undefined).length !== 1) issues.add(path, 'needs exactly one of from, template and value');
  if (value.template !== undefined && !isTemplate(value.template)) issues.add(`${path}.template`, 'has a placeholder that is not {{/pointer}}');
}
const itemRule = refine(object({ to: pointer({}) }, source), checkSource);
/** `each`: what every item of the list at `from` becomes. A template of a pack goes into one list; a tenant's own binding may go further. */
const mappingRule = refine(object({ to: pointer({}) }, { ...source, each: list(itemRule, 1, 64) }), (value, path, issues) => {
  checkSource(value, path, issues);
  if (value.each && value.from === undefined) issues.add(`${path}.each`, 'belongs to a rule with from');
});
const mapping = list(mappingRule, 0, 64);

/** What the action runs on when the tenant has no binding of its own: a hook of this pack, or demonstration data. */
const binding = object(
  { target: refine(object({ kind: oneOf(['pack', 'fixture']) }, { ref: name }), (value, path, issues) => {
    if ((value.kind === 'pack') !== (value.ref !== undefined)) issues.add(`${path}.ref`, 'names the hook, for the kind pack only');
  }) },
  { argumentMapping: mapping, resultMapping: mapping, approval: object({ state: oneOf(['draft', 'pending', 'approved', 'rejected', 'revoked']) }) },
);

/** What helps to fill a slot from what the customer wrote, or to offer choices. */
const slotHint = object({}, {
  /** The first pattern that matches gives the value: `value` when it has one, else its first group. */
  patterns: list(object({ pattern }, { value: text(256) }), 1, 16),
  /** Choices to offer: the values at `path` in the result of a read action. */
  options: object({ action: actionId, path: pointer({ wildcard: true }) }),
});

/** In the words the kernel can check, and no others: a schema that is not enforced would only look as if it held. */
const resultSchema = refine(jsonObject, (value, path, issues) => {
  const problem = resultSchemaProblem(value);
  if (problem !== undefined) issues.add(path, problem);
});

export const action = object(
  {
    id: actionId, title: localized, description: sentence, access: oneOf(['read', 'write']), riskTier: oneOf(RISK_TIERS), minStrategyLevel: level, maxAutonomy: level,
    slots: list(slot, 0, 64), confirmation: oneOf(['never', 'policy', 'always']), resultMasking: masks, dataClassification: name, idempotent: boolean,
  },
  {
    timeoutMs: integer(100, 60_000), resultSchema, routing: hint, binding,
    ui: object({ component: name, version: integer(1, 1000) }),
    personalFields: list(field, 0, 64), plainFields: list(field, 0, 64),
    slotHints: record(SLOT, slotHint, 64),
    /** It only tells the customer something, so a workflow may take it to notify. Format 3. */
    notifies: oneOf([true]),
    /** It asks for a person. Where the tenant has queues of its own, a case in this one is opened instead, and the action is not requested. Format 3. */
    handsOver: id,
  },
);
export const actionsFile = object({ actions: list(action, 1, 200) });

/** `signal`: what a request to this agent says is going on in the conversation, such as a complaint. The runtime passes the signals of a session to the pack's suggestion action. */
const subAgent = object({ id, displayName: localized, routing: hint, actions: list(actionId, 1, 64) }, { signal: name });
export const agentFile = object({ id, displayName: localized, description: sentence, ceiling: level, routing: hint, subAgents: list(subAgent, 1, 32) }, { signal: name });

export const routingRule = object(
  { id, reason: sentence, all: patterns, agent: id },
  {
    none: patterns, subAgent: id, action: actionId, locked: boolean,
    /** What it places cannot wait, such as a theft: it goes to people also when the plan of the tenant takes nothing new. Format 3. */
    urgent: oneOf([true]),
    /** Asked only where the packs' own rules, or their rules and patterns, have found no action. What the wizard makes of the words of a tenant stands there. */
    after: oneOf(['rules', 'patterns']),
  },
);
export const routingFile = object({ rules: list(routingRule, 0, 200) });

/** One value of an earlier step, compared with fixed ones. No text is searched. */
export const COMPARISONS = ['eq', 'in', 'lt', 'lte', 'gt', 'gte'] as const;
const branchCase = object({ from: pointer({}), op: oneOf(COMPARISONS), value: json, next: id });
const span = text(8, /^[1-9]\d{0,5}[mhd]$/, 'a time such as 30m, 48h or 3d');
const step = object(
  /** `collect` is what format 2 calls `ask`. */
  { id, kind: oneOf(['collect', 'ask', 'action', 'approval', 'wait', 'notify', 'branch', 'say', 'handoff', 'end']) },
  {
    action: actionId, arguments: record(SLOT, object({}, { from: pointer({}), value: json }), 64), slots: list(slot, 1, 32), text: localized, queue: id, next: id, onFailure: id,
    /** The action step an approval decides on. */
    covers: id, within: span, event: id, onRefused: id, onExpired: id, cases: list(branchCase, 1, 16),
  },
);
export const workflowFile = object({ id, title: localized, description: sentence, start: id, steps: list(step, 1, 64) }, { patterns });

const disclosure = object({ version: text(64), locale, text: sentence, show: oneOf(['conversation_start', 'every_answer']) });
export const disclosures = list(disclosure, 1, 64);
export const retentionRules = record(/^[a-z][a-z0-9_.-]{0,63}$/, integer(1, 36_500), 32);
const evalSet = object(
  { id, kind: oneOf(['routing', 'grounding', 'slot_fill', 'multi_intent', 'retrieval', 'policy', 'scenario', 'red_team']), threshold: number, description: sentence },
  {
    /** Only a model settles these cases: no rule, no pattern and no document does. The gate holds a set to that, and asks for one in every language of the pack. */
    needsModel: oneOf([true]),
    /** An earlier result on the cases that ask the same as they did then: the previous platform's, or this platform's first. The evaluation stage fails below it. */
    baseline: object({ passed: integer(0, 100_000), total: integer(1, 100_000) }),
    /** Cases that ask something else than they did there, and what was changed. The baseline does not count them. */
    changed: record(/^[a-z0-9][a-z0-9._-]{0,63}$/, sentence, 5000),
  },
);

export const manifestFile = object(
  {
    format: oneOf(PACK_FORMATS), id, version: text(64, VERSION, 'a version such as 1.2.0'), displayName: localized, description: sentence,
    locales: list(locale, 1, 32), defaultLocale: locale, autonomy: object({ ceiling: level }), disclosures, retention: object({ rules: retentionRules }),
    rulebook: list(object({ id: name, text: localized }), 1, 100), evals: list(evalSet, 0, 32),
  },
  {
    /** What somebody who tries the pack may ask first. Each is answered from the demonstration data, in every language it is given in, without a model. */
    firstQuestions: list(localized, 1, 4),
    demoTenants: list(id, 0, 16), components: list(object({ id: name, version: integer(1, 1000) }), 0, 100), knowledgeLanes: list(id, 0, 32), synonyms,
    dataClasses: list(object({ id: name, description: sentence }), 0, 32),
    /**
     * What every amount of the pack's actions is counted in: its code, and the words and signs customers write for it. `others`:
     * another currency whose name holds one of these words. An amount with any other currency beside it is asked for again.
     */
    currency: object({ code: text(3, /^[A-Z]{3}$/, 'a currency code of three letters'), words: list(moneyWord, 1, 64) }, { others: list(moneyWord, 1, 64) }),
    /** Fields that never leave in full: demonstration data that holds one must have a mask over it. */
    maskedFields: list(field, 0, 64),
    /**
     * What systems of this industry call a customer (`customer`) and the numbers one is found by (`number`), each as one
     * word in small letters. The import of a tenant's own system reads the names of fields with them.
     */
    fieldWords: object({}, { customer: list(word, 1, 64), number: list(word, 1, 64) }),
  },
);

const fixture = object({ default: jsonObject }, { cases: list(object({ when: record(SLOT, json, 16), result: jsonObject }), 1, 32) });
export const fixturesFile = object({ fixtures: record(ACTION_ID, fixture, 200) });

const PATH = /^\/[A-Za-z0-9/_{}.-]{0,255}$/;
/** What a tenant can start from when it connects its own system. A template: nothing runs on it until the tenant's binding is approved. */
export const connectionFile = object({
  id, displayName: localized, kind: name, description: sentence,
  operations: record(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, object({ method: oneOf(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']), path: text(256, PATH, 'a path that starts with /') }), 100),
  bindings: list(object(
    { actionId, operation: text(64), argumentMapping: mapping, /** What is taken from the answer; the rest of it is left out. */ resultMapping: list(mappingRule, 1, 64) },
    { /** Masks for the names the system uses, beside those of the action: for the binding's `settings.resultMasking`. */ resultMasking: masks },
  ), 1, 200),
});

export type Manifest = Infer<typeof manifestFile>;
export type ActionDoc = Infer<typeof action>;
export type SlotDoc = Infer<typeof slot>;
export type AgentDoc = Infer<typeof agentFile>;
export type RoutingRule = Infer<typeof routingRule>;
export type StepDoc = Infer<typeof step>;
export type WorkflowDoc = Infer<typeof workflowFile>;
export type ConnectionDoc = Infer<typeof connectionFile>;
export type FixtureDoc = Infer<typeof fixture>;
export type EvalSetDoc = Infer<typeof evalSet>;
export type DisclosureDoc = Infer<typeof disclosure>;
