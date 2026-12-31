/** What the steps of a workflow read, compare and wait for: checked when a pack or an overlay is loaded, so that a run does not find it out. Decision 0122. */
import type { ActionDoc, StepDoc as Step, WorkflowDoc } from './format.js';
import { covers, tokensOf } from './pointer.js';
import type { Issues } from './schema.js';

const MINUTES = { m: 1, h: 60, d: 24 * 60 } as const;
const DAY = MINUTES.d;
/** The longest time a step may name, in days. */
const LONGEST: Partial<Record<Step['kind'], number>> = { approval: 30, wait: 90 };

/** A time such as `48h`, in minutes. */
export const minutesOf = (span: string): number => Number(span.slice(0, -1)) * MINUTES[span.slice(-1) as keyof typeof MINUTES];

/** Every step this one may go on to. */
export const after = (step: Step): readonly string[] =>
  [step.next, step.onFailure, step.onRefused, step.onExpired, ...(step.cases ?? []).map(({ next }) => next)].filter((id) => id !== undefined);

const asks = ({ kind }: Step): boolean => kind === 'ask' || kind === 'collect';

/** Whether another step gives the value at this pointer. */
export function checkSource(from: string, name: string, step: Step, flow: WorkflowDoc, at: string, issues: Issues): void {
  const [stepId, part] = tokensOf(from) ?? [];
  const origin = flow.steps.find(({ id }) => id === stepId);
  if (!origin || stepId === step.id) issues.add(at, `${name} is read from ${stepId ?? ''}, which is not another step`);
  else if (asks(origin) && !origin.slots?.some((slot) => slot.name === part)) issues.add(at, `${name} is read from ${origin.id}, which does not collect ${part ?? 'anything'}`);
  else if (!asks(origin) && origin.kind !== 'action') issues.add(at, `${name} is read from ${origin.id}, which gives nothing`);
}

export function checkTimes(step: Step, flow: WorkflowDoc, at: string, issues: Issues): void {
  const longest = LONGEST[step.kind];
  if (longest !== undefined && step.within !== undefined && minutesOf(step.within) > longest * DAY) issues.add(at, `within is longer than ${longest} days`);
  if (step.kind !== 'wait') return;
  if (step.event !== undefined && step.onExpired === undefined) issues.add(at, `waits for ${step.event} and has no onExpired`);
  if (step.event === undefined && step.onExpired !== undefined) issues.add(at, 'has onExpired and waits for no event');
  if (step.event !== undefined && flow.steps.some((other) => other !== step && other.kind === 'wait' && other.event === step.event)) issues.add(at, `waits for ${step.event}, which another wait names`);
}

const ORDERED: ReadonlySet<string> = new Set(['lt', 'lte', 'gt', 'gte']);
const NUMERIC: ReadonlySet<string> = new Set(['number', 'integer', 'amount']);
const single = (value: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof value);

/** A comparison that can never be made would end every run that comes to it. */
export function checkBranch(step: Step, flow: WorkflowDoc, actions: ReadonlyMap<string, ActionDoc>, at: string, issues: Issues): void {
  for (const { from, op, value } of step.cases ?? []) {
    checkSource(from, from, step, flow, at, issues);
    const [stepId, ...rest] = tokensOf(from) ?? [];
    const origin = flow.steps.find(({ id }) => id === stepId);
    const type = origin?.slots?.find(({ name }) => name === rest[0])?.type;
    if (ORDERED.has(op) && typeof value !== 'number') issues.add(at, `${op} compares numbers`);
    if (ORDERED.has(op) && type !== undefined && !NUMERIC.has(type)) issues.add(at, `${op} compares numbers, and ${from} is none`);
    if (op === 'eq' && !single(value)) issues.add(at, 'eq needs one value');
    if (op === 'in' && !(Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(single))) issues.add(at, 'in needs a list of 1 to 100 values');
    const masks = (origin?.action === undefined ? undefined : actions.get(origin.action))?.resultMasking ?? [];
    if (masks.some((mask) => covers(tokensOf(mask.path) ?? [], rest))) issues.add(at, `${from} is masked, so it can never be compared`);
  }
}

/** The steps that have given their values on every way from the start to each step. An action that failed has given none. */
function givenBefore(flow: WorkflowDoc): ReadonlyMap<string, ReadonlySet<string>> {
  const steps = new Map(flow.steps.map((step) => [step.id, step]));
  const known = new Map<string, ReadonlySet<string>>([[flow.start, new Set()]]);
  const queue = [flow.start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const step = steps.get(id);
    const here = known.get(id);
    if (!step || !here) continue;
    for (const next of new Set(after(step))) {
      // By `next` alone it has given something, and only if no other way leads to the same step.
      const gave = (asks(step) || step.kind === 'action') && next === step.next && step.onFailure !== next;
      const there = gave ? new Set([...here, id]) : here;
      const before = known.get(next);
      const both = before ? new Set([...before].filter((one) => there.has(one))) : there;
      if (before && both.size === before.size) continue;
      known.set(next, both);
      queue.push(next);
    }
  }
  return known;
}

function leadsTo(flow: WorkflowDoc, from: string | undefined, to: string): boolean {
  const seen = new Set<string>();
  const queue = from === undefined ? [] : [from];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...after(flow.steps.find((step) => step.id === id) ?? { id, kind: 'end' }));
  }
  return false;
}

/** Staff decide on an action with its values, so both have to be there when they are asked. */
export function checkApproval(step: Step, flow: WorkflowDoc, at: string, issues: Issues): void {
  if (step.covers === undefined) return;
  const covered = flow.steps.find(({ id }) => id === step.covers);
  if (covered?.kind !== 'action') return issues.add(at, `covers ${step.covers}, which is not an action step`);
  if (!leadsTo(flow, step.next, covered.id)) issues.add(at, `covers ${covered.id}, which its next does not lead to`);
  const known = givenBefore(flow).get(step.id);
  for (const { from } of Object.values(covered.arguments ?? {})) {
    if (from !== undefined && known && !known.has(tokensOf(from)?.[0] ?? '')) issues.add(at, `covers ${covered.id}, which reads ${from}, and that is not known on every way to here`);
  }
}
