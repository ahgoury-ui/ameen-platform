/**
 * Whether a workflow can be followed: every step exists and can be reached, every way ends, and
 * an action step gives the action what it needs. How a workflow runs is the runtime's business.
 * What the steps of format 3 say about values and times is in `workflow-values.ts`.
 */
import type { PackContent } from './content.js';
import { ADDED_WORKFLOW_PREFIX, type ActionDoc, type StepDoc as Step, type WorkflowDoc } from './format.js';
import type { Issues } from './schema.js';
import { after, checkApproval, checkBranch, checkSize, checkSource, checkTimes } from './workflow-values.js';

const LAST: ReadonlySet<Step['kind']> = new Set(['end', 'handoff']);
type Parts = { readonly needs: readonly (keyof Step)[]; readonly may: readonly (keyof Step)[] };
const ASK: Parts = { needs: ['slots', 'next'], may: ['text'] };
/** What each kind of step has beyond its id, and what it may have. */
const PARTS: Readonly<Record<Step['kind'], Parts>> = {
  collect: ASK,
  ask: ASK,
  action: { needs: ['action', 'arguments', 'next', 'onFailure'], may: ['text'] },
  approval: { needs: ['covers', 'within', 'next', 'onRefused', 'onExpired'], may: ['text'] },
  wait: { needs: ['within', 'next'], may: ['event', 'onExpired', 'text'] },
  notify: { needs: ['action', 'arguments', 'next'], may: [] },
  branch: { needs: ['cases', 'next'], may: [] },
  say: { needs: ['text', 'next'], may: [] },
  handoff: { needs: ['queue'], may: ['text'] },
  end: { needs: [], may: ['text'] },
};
const FORMAT_3: ReadonlySet<Step['kind']> = new Set(['ask', 'approval', 'wait', 'notify', 'branch']);

function checkArguments(step: Step, action: ActionDoc, flow: WorkflowDoc, at: string, issues: Issues): void {
  const given = step.arguments ?? {};
  for (const name of Object.keys(given)) {
    const slot = action.slots.find((known) => known.name === name);
    if (!slot) issues.add(at, `gives ${name}, which is not a slot of ${action.id}`);
    else if (slot.bind) issues.add(at, `gives ${name}, which only the gateway sets`);
  }
  for (const slot of action.slots) if (slot.required && !slot.bind && !Object.hasOwn(given, slot.name)) issues.add(at, `does not give ${slot.name}, which ${action.id} needs`);
  for (const [name, source] of Object.entries(given)) {
    if ((source.from === undefined) === (source.value === undefined)) issues.add(at, `${name} needs exactly one of from and value`);
    if (source.from !== undefined) checkSource(source.from, name, step, flow, at, issues);
  }
}

function checkStep(step: Step, flow: WorkflowDoc, actions: ReadonlyMap<string, ActionDoc>, issues: Issues): void {
  const at = `workflow ${flow.id} step ${step.id}`;
  const { needs, may } = PARTS[step.kind];
  for (const part of needs) if (step[part] === undefined) issues.add(at, `is a ${step.kind} and has no ${part}`);
  for (const part of Object.keys(step) as (keyof Step)[]) if (part !== 'id' && part !== 'kind' && !needs.includes(part) && !may.includes(part)) issues.add(at, `is a ${step.kind} and cannot have ${part}`);
  for (const next of after(step)) if (!flow.steps.some(({ id }) => id === next)) issues.add(at, `goes on to ${next}, which does not exist`);
  for (const slot of step.slots ?? []) if (slot.bind || !slot.prompt) issues.add(at, `asks for ${slot.name}, which has no prompt or is set by the gateway`);
  checkTimes(step, flow, at, issues);
  if (step.kind === 'branch') checkBranch(step, flow, actions, at, issues);
  if (step.kind === 'approval') checkApproval(step, flow, at, issues);
  if (step.action === undefined) return;
  const action = actions.get(step.action);
  if (step.kind === 'notify' && action && !action.notifies) issues.add(at, `names ${action.id}, which is not marked with notifies`);
  if (!action) issues.add(at, `names the action ${step.action}, which does not exist`);
  else checkArguments(step, action, flow, at, issues);
}

/** Steps reached from the start, and those from which an end is reached. */
function checkWays(flow: WorkflowDoc, issues: Issues): void {
  const steps = new Map(flow.steps.map((step) => [step.id, step]));
  const reached = new Set<string>();
  const queue = [flow.start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const step = steps.get(id);
    if (!step || reached.has(id)) continue;
    reached.add(id);
    queue.push(...after(step));
  }
  if (!steps.has(flow.start)) issues.add(`workflow ${flow.id}`, `starts at ${flow.start}, which does not exist`);
  for (const id of steps.keys()) if (!reached.has(id)) issues.add(`workflow ${flow.id} step ${id}`, 'is never reached');
  const ends = new Set(flow.steps.filter(({ kind }) => LAST.has(kind)).map(({ id }) => id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const step of flow.steps) if (!ends.has(step.id) && after(step).some((id) => ends.has(id))) grew = Boolean(ends.add(step.id));
  }
  for (const id of reached) if (!ends.has(id)) issues.add(`workflow ${flow.id} step ${id}`, 'leads to no end');
}

export function checkWorkflows(content: PackContent, actions: ReadonlyMap<string, ActionDoc>, issues: Issues): void {
  const seen = new Set<string>();
  for (const flow of content.workflows) {
    if (seen.has(flow.id)) issues.add('workflows', `${flow.id} is used twice`);
    seen.add(flow.id);
    const ids = new Set(flow.steps.map(({ id }) => id));
    if (ids.size !== flow.steps.length) issues.add(`workflow ${flow.id}`, 'has two steps with one id');
    for (const step of flow.steps) checkStep(step, flow, actions, issues);
    checkWays(flow, issues);
    checkSize(flow, issues);
  }
}

/** What belongs to a later format than the pack says, so that a loader that reads only the earlier one refuses the pack by its number. */
export function checkFormat(content: PackContent, issues: Issues): void {
  const { format } = content.manifest;
  const late = (at: string, what = 'is'): void => issues.add(at, `${what} of format 3, and pack.json says ${format}`);
  for (const { id, notifies, handsOver } of content.actions) {
    if (notifies && format < 3) late(id, 'notifies is');
    if (handsOver !== undefined && format < 3) late(id, 'handsOver is');
  }
  for (const { id, urgent } of content.routing) if (urgent && format < 3) late(`rule ${id}`, 'urgent is');
  for (const flow of content.workflows) {
    for (const step of flow.steps) if (format < 3 && FORMAT_3.has(step.kind)) late(`workflow ${flow.id} step ${step.id}`);
    if (format < 3) continue;
    checkWords(flow, issues);
    if (flow.id.startsWith(ADDED_WORKFLOW_PREFIX)) issues.add(`workflow ${flow.id}`, `may not start with ${ADDED_WORKFLOW_PREFIX}, which is for the workflows of tenants`);
  }
}

/** What format 3 asks for beyond format 2: one word for one step, and an action, whose agent answers for the workflow. A pack that says 2 loads as it did. */
export function checkWords(flow: WorkflowDoc, issues: Issues): void {
  if (!flow.steps.some(({ kind }) => kind === 'action')) issues.add(`workflow ${flow.id}`, 'has no action step, so no agent is responsible for it and nobody can ask for it');
  for (const { id, kind } of flow.steps) if (kind === 'collect') issues.add(`workflow ${flow.id} step ${id}`, 'is called ask in format 3');
}
