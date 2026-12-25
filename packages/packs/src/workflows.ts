/**
 * Whether a workflow can be followed: every step exists and can be reached, every way ends, and
 * an action step gives the action what it needs. How a workflow runs is the runtime's business.
 */
import type { PackContent } from './content.js';
import type { ActionDoc, WorkflowDoc } from './format.js';
import { tokensOf } from './pointer.js';
import type { Issues } from './schema.js';

type Step = WorkflowDoc['steps'][number];
const LAST: ReadonlySet<Step['kind']> = new Set(['end', 'handoff']);
/** What each kind of step has beyond its id, and what it may have. */
const PARTS: Readonly<Record<Step['kind'], { readonly needs: readonly (keyof Step)[]; readonly may: readonly (keyof Step)[] }>> = {
  collect: { needs: ['slots', 'next'], may: ['text'] },
  action: { needs: ['action', 'arguments', 'next', 'onFailure'], may: ['text'] },
  say: { needs: ['text', 'next'], may: [] },
  handoff: { needs: ['queue'], may: ['text'] },
  end: { needs: [], may: ['text'] },
};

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
    const [stepId, part] = tokensOf(source.from) ?? [];
    if (source.from === undefined) continue;
    const origin = flow.steps.find(({ id }) => id === stepId);
    if (!origin || stepId === step.id) issues.add(at, `${name} is read from ${stepId ?? ''}, which is not another step`);
    else if (origin.kind === 'collect' && !origin.slots?.some((slot) => slot.name === part)) issues.add(at, `${name} is read from ${origin.id}, which does not collect ${part ?? 'anything'}`);
    else if (origin.kind !== 'collect' && origin.kind !== 'action') issues.add(at, `${name} is read from ${origin.id}, which gives nothing`);
  }
}

function checkStep(step: Step, flow: WorkflowDoc, actions: ReadonlyMap<string, ActionDoc>, issues: Issues): void {
  const at = `workflow ${flow.id} step ${step.id}`;
  const { needs, may } = PARTS[step.kind];
  for (const part of needs) if (step[part] === undefined) issues.add(at, `is a ${step.kind} and has no ${part}`);
  for (const part of Object.keys(step) as (keyof Step)[]) if (part !== 'id' && part !== 'kind' && !needs.includes(part) && !may.includes(part)) issues.add(at, `is a ${step.kind} and cannot have ${part}`);
  for (const next of [step.next, step.onFailure]) if (next !== undefined && !flow.steps.some(({ id }) => id === next)) issues.add(at, `goes on to ${next}, which does not exist`);
  for (const slot of step.slots ?? []) if (slot.bind || !slot.prompt) issues.add(at, `asks for ${slot.name}, which has no prompt or is set by the gateway`);
  if (step.action === undefined) return;
  const action = actions.get(step.action);
  if (!action) issues.add(at, `names the action ${step.action}, which does not exist`);
  else checkArguments(step, action, flow, at, issues);
}

/** Steps reached from the start, and those from which an end is reached. */
function checkWays(flow: WorkflowDoc, issues: Issues): void {
  const steps = new Map(flow.steps.map((step) => [step.id, step]));
  const after = (step: Step): readonly string[] => [step.next, step.onFailure].filter((id) => id !== undefined);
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
  }
}
