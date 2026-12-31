/** What a run reads from its earlier steps: the arguments of an action, the value a branch compares, and what of a result is worth keeping. */
import { canonicalJson, type ActionDef, type CryptoRegistry, type JsonObject, type JsonValue } from '@ameen/kernel';
import { isRecord } from '../text.js';
import { BOUNDS, type CaseView, type FlowView, type RunRecord, type StepView } from './types.js';

/** Why a run cannot go on from here. It ends as failed, and staff read the reason. */
export class RunFault extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`the run cannot go on: ${reason}`);
    this.name = 'RunFault';
    this.reason = reason;
  }
}

const tokens = (pointer: string): string[] => pointer.slice(1).split('/').map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));

function valueAt(root: JsonValue | undefined, path: readonly string[]): JsonValue | undefined {
  let found = root;
  for (const token of path) {
    if (Array.isArray(found)) found = /^\d{1,9}$/.test(token) ? (found as readonly JsonValue[])[Number(token)] : undefined;
    else found = isRecord(found) && Object.hasOwn(found, token) ? (found as JsonObject)[token] : undefined;
  }
  return found;
}

/** The value at `/step/name…`, as an earlier step gave it. */
export function given(values: RunRecord['values'], from: string): JsonValue | undefined {
  const [step = '', ...rest] = tokens(from);
  return Object.hasOwn(values, step) ? valueAt(values[step], rest) : undefined;
}

/** Whether a run can hold the workflow and still work: a stored overlay may be older than the check of the loader. */
export const fitsRun = ({ id, title, start, steps }: FlowView): boolean => canonicalJson({ id, title, start, steps } as unknown as JsonObject).length <= BOUNDS.flowChars;

export const stepOf = (flow: FlowView, id: string): StepView | undefined => flow.steps.find((step) => step.id === id);

/** Whether something outside the conversation has happened for a run. Then it does not end because its customer talks of something else. */
export const underWay = ({ acted, history, flow }: RunRecord): boolean => acted === true || history.some(({ step }) => ['approval', 'wait'].includes(stepOf(flow, step)?.kind ?? ''));

/** Whether a run waits for its customer beyond the conversation: it is under way, or they were told to come back signed in. Otherwise its question is one like every other, and is over with it. */
export const lasts = (run: RunRecord): boolean => underWay(run) || (run.wait?.what === 'presence' && !run.sending);

/** Every pointer a step reads. */
const reads = (step: StepView): string[] => [...Object.values(step.arguments ?? {}).flatMap(({ from }) => (from === undefined ? [] : [from])), ...(step.cases ?? []).map(({ from }) => from)];

/**
 * The arguments of a step. A value the customer was free not to give is left out; any other that is
 * not there ends the run: an action is never asked for with less than the workflow says.
 */
export function argumentsOf(flow: FlowView, step: StepView, action: ActionDef, values: RunRecord['values']): JsonObject {
  const args: Record<string, JsonValue> = {};
  for (const [name, source] of Object.entries(step.arguments ?? {})) {
    const value = source.from === undefined ? source.value : given(values, source.from);
    if (value !== undefined) {
      args[name] = value;
      continue;
    }
    const [origin = '', slot] = tokens(source.from ?? '/');
    const free = stepOf(flow, origin)?.slots?.some((one) => one.name === slot && !one.required) === true && Object.hasOwn(values, origin);
    if (!free || action.slots.some((one) => one.name === name && one.required)) throw new RunFault('value_missing');
  }
  return args;
}

/** What a customer said yes to and staff decide on: the action in its version, with its values. */
export const digestOf = (crypto: Pick<CryptoRegistry, 'hash' | 'formatDigest'>, action: Pick<ActionDef, 'id' | 'version'>, args: JsonObject): string => crypto.formatDigest(crypto.hash('sha-256', canonicalJson(['run.action', action.id, action.version, args])));

/** A text the gateway put in the place of a value it hides. The loader refuses a comparison the pack itself masks; a mask of a tenant's binding shows only here. */
const hidden = (value: JsonValue): boolean => typeof value === 'string' && /^(\*{4}|\[redacted\]$|sha-\d+:)/.test(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** An amount the customer gave is kept as a decimal text, as it goes to the system. It is compared as the number it is, unless a number could not hold it. */
function comparable(flow: FlowView, from: string, value: JsonValue | undefined): JsonValue | undefined {
  const [step = '', slot] = tokens(from);
  const amount = stepOf(flow, step)?.slots?.some(({ name, type }) => name === slot && type === 'amount') === true;
  if (!amount || typeof value !== 'string') return value;
  return /^\d+(\.\d+)?$/.test(value) && value.replace('.', '').length <= 15 ? Number(value) : undefined;
}

/** Whether a case holds. What cannot be compared is not "no": it ends the run. */
export function holds(one: CaseView, values: RunRecord['values'], flow: FlowView): boolean {
  const value = comparable(flow, one.from, given(values, one.from));
  if (value === undefined || value === null || typeof value === 'object' || hidden(value)) throw new RunFault('not_comparable');
  const same = (other: JsonValue): boolean => {
    if (typeof other !== typeof value) throw new RunFault('not_comparable');
    return other === value;
  };
  switch (one.op) {
    case 'eq': return same(one.value);
    case 'in': {
      if (!Array.isArray(one.value)) throw new RunFault('not_comparable');
      const known = (one.value as readonly JsonValue[]).filter((other) => typeof other === typeof value);
      if (known.length === 0) throw new RunFault('not_comparable');
      return known.includes(value);
    }
    default: {
      if (!isNumber(value) || !isNumber(one.value)) throw new RunFault('not_comparable');
      return one.op === 'lt' ? value < one.value : one.op === 'lte' ? value <= one.value : one.op === 'gt' ? value > one.value : value >= one.value;
    }
  }
}

function put(into: Record<string, unknown>, path: readonly string[], value: JsonValue): void {
  const [token = '', ...rest] = path;
  if (rest.length === 0) return void (into[token] = value);
  const inner = isRecord(into[token]) ? (into[token] as Record<string, unknown>) : {};
  into[token] = inner;
  put(inner, rest, value);
}

/**
 * Of a result only what a step of the workflow reads. The rest is in no run. The action was carried
 * out, whatever its result is like: a value that is too large is left out and does not make a
 * failure of it. A step that reads it finds nothing there.
 */
export function worthKeeping(flow: FlowView, stepId: string, result: JsonValue): { readonly values: JsonObject; readonly whole: boolean } {
  const kept: Record<string, unknown> = {};
  let whole = true;
  for (const pointer of new Set(flow.steps.flatMap(reads))) {
    const [step, ...rest] = tokens(pointer);
    const value = step === stepId && rest.length > 0 ? valueAt(result, rest) : undefined;
    if (value === undefined) continue;
    if (canonicalJson(value).length > BOUNDS.valueChars) whole = false;
    else put(kept, rest, value);
  }
  return { values: kept as JsonObject, whole };
}
