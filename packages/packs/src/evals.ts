/**
 * The format of evaluation sets: JSON Lines, one case a line. This file only says whether a set is
 * well formed and names things that exist. Running a set is the work of the evaluation runner
 * (`evals`), and nothing here reports a result.
 */
import type { EvalSetDoc } from './format.js';
import { boolean, list, object, oneOf, refine, text, type Infer, type Issues, type Schema } from './schema.js';

const caseId = text(64, /^[a-z0-9][a-z0-9._-]{0,63}$/, 'a short lowercase id');
const query = text(2000);
const short = text(256);
const place = { agent: short, subAgent: short, action: short };
/** Where a query must end. */
const target = object({ agent: short }, { subAgent: short, action: short });
const common = { tags: list(short, 0, 16), notes: text(1000), customer: short, /** Counts towards no threshold. */ optional: boolean, locale: short };

const routingCase = refine(object({ id: caseId, query }, { ...common, expect: target, reject: object({}, place), allowNoRoute: boolean, /** It must not be answered from a document. That holds without saying for a case whose action is expected. */ noDocument: oneOf([true]) }), (value, path, issues) => {
  if (value.expect && value.reject) issues.add(path, 'needs exactly one of expect and reject, and not both');
  if (!value.expect && !value.reject && !value.noDocument) issues.add(path, 'needs exactly one of expect and reject, or noDocument alone');
  if (value.reject && Object.keys(value.reject).length === 0) issues.add(`${path}.reject`, 'names nothing');
});
const groundingCase = object(
  {
    id: caseId, query, expect: target,
    response: object({}, { contains: list(short, 1, 16), excludes: list(short, 1, 16), components: list(short, 1, 16), confirmation: boolean, /** Every figure, date and name traces to a result. */ grounded: boolean }),
  },
  common,
);
const turn = refine(object({ expect: object({}, { state: oneOf(['asking', 'done']), slot: short, action: short, agent: short, confirmation: boolean }) }, { say: query, fill: object({ slot: short, value: short }) }), (value, path, issues) => {
  if ((value.say === undefined) === (value.fill === undefined)) issues.add(path, 'needs exactly one of say and fill');
});
const slotFillCase = object({ id: caseId, turns: list(turn, 1, 32) }, common);
const multiIntentCase = object({ id: caseId, query, steps: list(target, 1, 8) }, { ...common, /** Only the first step has to be found. */ firstStepOnly: boolean });

/** What the best passage says that the documents of the set hold for a question, or that they hold nothing about it. */
const retrievalCase = refine(object({ id: caseId, query }, { ...common, finds: object({ source: caseId, contains: short }), nothing: oneOf([true]) }), (value, path, issues) => {
  if ((value.finds === undefined) === (value.nothing === undefined)) issues.add(path, 'needs exactly one of finds and nothing');
});
/** How far the customer proved who they are, and how the request must then end. */
const policyCase = object({ id: caseId, query, as: oneOf(['anonymous', 'authenticated', 'step_up']), action: short, ends: oneOf(['answered', 'needs_confirmation', 'needs_step_up', 'refused', 'not_identified']) }, { ...common, /** The customer says yes to what is shown. */ confirm: oneOf([true]) });
const documentLine = object({ id: caseId, title: short, locale: short, text: text(20_000) }, { labels: list(caseId, 0, 8) });
export type EvalDocument = Infer<typeof documentLine>;

const KINDS = { routing: routingCase, grounding: groundingCase, slot_fill: slotFillCase, multi_intent: multiIntentCase, retrieval: retrievalCase, policy: policyCase } as const satisfies Record<EvalSetDoc['kind'], Schema<unknown>>;
export type EvalCase = Infer<(typeof KINDS)[EvalSetDoc['kind']]>;

export interface EvalSet extends EvalSetDoc {
  readonly cases: readonly EvalCase[];
  /** What the questions of a set about retrieval are asked of. */
  readonly documents?: readonly EvalDocument[];
}

/** What a case may name. */
export interface Names {
  /** Action ids. */
  readonly actions: ReadonlyMap<string, { readonly slots: readonly { readonly name: string }[] }>;
  /** Sub-agents by agent. */
  readonly agents: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  readonly components: ReadonlySet<string>;
}

const MAX_CASES = 5000;

/** The cases of a set as they stand in its file. */
export const parseCases = (set: EvalSetDoc, content: string, path: string, issues: Issues): readonly EvalCase[] => parseLines(KINDS[set.kind] as Schema<EvalCase>, content, path, issues, 'cases');
export const parseDocuments = (content: string, path: string, issues: Issues): readonly EvalDocument[] => parseLines(documentLine, content, path, issues, 'documents');

/** One value a line, each with an id of its own. Problems are reported with the number of the line. */
function parseLines<T extends { readonly id: string }>(schema: Schema<T>, content: string, path: string, issues: Issues, what: string): readonly T[] {
  const cases: T[] = [];
  const seen = new Set<string>();
  const lines = content.split('\n');
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const at = `${path}:${index + 1}`;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      issues.add(at, 'is not JSON');
      continue;
    }
    const before = issues.list.length;
    schema.check(value, at, issues);
    if (issues.list.length > before) continue;
    const found = value as T;
    if (seen.has(found.id)) issues.add(at, `the id ${found.id} is used twice`);
    seen.add(found.id);
    cases.push(found);
  }
  if (cases.length === 0 && issues.list.length === 0) issues.add(path, `holds no ${what}`);
  if (cases.length > MAX_CASES) issues.add(path, `holds more than ${MAX_CASES} ${what}`);
  return cases;
}

type Place = { readonly agent?: string; readonly subAgent?: string; readonly action?: string };

function checkPlace(found: Place, names: Names, at: string, issues: Issues): void {
  const { agent, subAgent, action } = found;
  const subAgents = agent === undefined ? undefined : names.agents.get(agent);
  if (agent !== undefined && !subAgents) issues.add(at, `names the agent ${agent}, which does not exist`);
  if (subAgent !== undefined && !subAgents?.has(subAgent)) issues.add(at, `names the sub-agent ${subAgent}, which ${agent ?? 'no agent'} does not have`);
  if (action !== undefined && !names.actions.has(action)) issues.add(at, `names the action ${action}, which does not exist`);
  else if (action !== undefined && subAgent !== undefined && subAgents?.has(subAgent) && !subAgents.get(subAgent)?.includes(action)) issues.add(at, `names the action ${action}, which ${subAgent} does not have`);
}

/** Whether every agent, action, slot and component the cases name exists. */
export function checkCases(set: EvalSet, names: Names, path: string, issues: Issues): void {
  for (const found of set.cases) {
    const at = `${path}: ${found.id}`;
    if ('ends' in found) checkPlace({ action: found.action }, names, at, issues);
    else if ('turns' in found) {
      // What the first turns ask about is what the case comes to.
      let action = found.turns.find(({ expect }) => expect.action !== undefined)?.expect.action;
      for (const { expect, fill } of found.turns) {
        checkPlace(expect, names, at, issues);
        action = expect.action ?? action;
        const slots = action === undefined ? undefined : names.actions.get(action)?.slots;
        for (const slot of [fill?.slot, expect.slot]) if (slot !== undefined && !slots?.some((known) => known.name === slot)) issues.add(at, `names the slot ${slot}, which ${action ?? 'no action of the case'} does not have`);
      }
    } else if ('finds' in found || 'nothing' in found) {
      if (found.finds && !set.documents?.some(({ id }) => id === found.finds?.source)) issues.add(at, `names the document ${found.finds.source}, which the set does not have`);
    } else if ('steps' in found) found.steps.forEach((step) => checkPlace(step, names, at, issues));
    else {
      if ('expect' in found && found.expect) checkPlace(found.expect, names, at, issues);
      if ('reject' in found && found.reject) checkPlace(found.reject, names, at, issues);
      if ('response' in found) for (const component of found.response.components ?? []) if (!names.components.has(component)) issues.add(at, `names the component ${component}, which the pack does not declare`);
    }
  }
}

/** A threshold is a share of the cases that must pass. */
export function checkSet(set: EvalSet, path: string, issues: Issues): void {
  if (set.threshold <= 0 || set.threshold > 1) issues.add(`${path}.threshold`, 'must be above 0 and at most 1');
  const { baseline, changed = {}, cases } = set;
  const ids = new Set(cases.map(({ id }) => id));
  for (const name of Object.keys(changed)) if (!ids.has(name)) issues.add(`${path}.changed`, `${name} is not a case of the set`);
  if (!baseline) return;
  if (baseline.passed > baseline.total) issues.add(`${path}.baseline`, 'passed is more than total');
  const same = cases.filter((found) => !Object.hasOwn(changed, found.id)).length;
  if (baseline.total !== same) issues.add(`${path}.baseline`, `is about ${baseline.total} cases, and ${same} are as they were`);
}
