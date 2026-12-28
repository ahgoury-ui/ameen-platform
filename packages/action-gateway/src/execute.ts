/**
 * The second half of the pipeline, for a request that policy let through: resolve the binding,
 * prepare the executor, run it once, map and mask the result, write the receipt. The same code
 * serves a request that was allowed and one that was confirmed.
 */
import { ErrorCodes, fitsResultSchema, isPlatformError, isRegionAllowed, resultSchemaProblem, type ActionBinding, type ActionDef, type ActionOutcome, type ConfirmationProof, type CustomerRef, type Digest, type ErrorCode, type ExecutorKind, type JsonObject, type JsonValue, type Principal, type ReceiptPolicy, type RegionTag, type Tenant, type TenantScope } from '@ameen/kernel';
import { bindingMasks, resolveBinding } from './bindings.js';
import type { Breaker } from './breaker.js';
import { codeOf, digestOf, fail, isCompleted, iso, jsonBytes, keyOf, own, publicError, reasonOf } from './common.js';
import { checkMaskedSources } from './hidden.js';
import { applyMapping, compileMapping, mapTree, type Mapping } from './mapping.js';
import { compileMasks, mark, reveal, type Masks } from './mask.js';
import { actionPart, bodyOf, refusedFields, writeBody, type Envelope } from './receipts.js';
import type { Registry } from './registry.js';
import { advanceRequest, storedOutcome, type RequestHandle } from './requests.js';
import type { Deps, PreparedExecution, StagedExecutor } from './types.js';
import { clearNote, markUnknown, noteWrite } from './unfinished.js';
import { watchExecution } from './watching.js';

export interface Parts {
  readonly bindings: Registry<ActionBinding>;
  readonly executors: ReadonlyMap<ExecutorKind, StagedExecutor>;
  readonly breaker: Breaker;
}

/** A request that may go on to a binding and an executor. */
export interface Authorised {
  readonly tenant: Tenant;
  readonly action: ActionDef;
  /** The checked arguments. */
  readonly args: JsonObject;
  /** Digest of the arguments as received, as on the receipts. */
  readonly argumentHash: Digest;
  readonly envelope: Envelope;
  readonly customer: CustomerRef;
  readonly principal: Principal | undefined;
  readonly handle: RequestHandle;
  readonly policy: ReceiptPolicy<'allow'> | ReceiptPolicy<'confirm'>;
  readonly confirmation?: ConfirmationProof;
}

const BINDING_CODES: readonly ErrorCode[] = ['binding_missing', 'credential_missing', 'forbidden', 'residency_violation', 'unavailable', 'validation_failed', 'integrity_failed', 'conflict', 'timeout'];
const EXECUTION_CODES: readonly ErrorCode[] = ['timeout', 'unavailable', 'rate_limited', 'not_found', 'conflict', 'validation_failed', 'credential_missing', 'forbidden', 'outcome_unknown'];
/** How a call can end without anyone having said whether it was carried out. */
const UNSETTLED: readonly ErrorCode[] = ['timeout', 'unavailable', 'internal', 'outcome_unknown'];
const PASSING: readonly ErrorCode[] = ['timeout', 'unavailable', 'rate_limited'];

/**
 * Records how a request ended and returns the outcome. The outcome and the receipt's body go into
 * the request's record first, so that a repeated request is given this outcome, and completes the
 * receipt should its write have failed here. Without a receipt there is no outcome: the call rejects.
 */
export async function settle(deps: Deps, scope: TenantScope, handle: RequestHandle | undefined, envelope: Envelope, fields: JsonObject, outcomeOf: (receiptId: string) => ActionOutcome): Promise<ActionOutcome> {
  const body = bodyOf(deps, envelope, fields);
  const outcome = outcomeOf(body.id);
  const kept = handle && (await advanceRequest(deps, scope, handle, { state: 'settled', outcome: storedOutcome(outcome), receipt: body as unknown as JsonObject }).catch(() => undefined));
  await writeBody(deps, scope, body);
  if (kept) await advanceRequest(deps, scope, kept, { receipt: null }).catch(() => undefined);
  return outcome;
}

/** A refusal or failure as the caller sees it: the code and its governed wording, nothing of the cause. */
export const failedOutcome = (code: ErrorCode, retryable?: boolean) => (receiptId: string): ActionOutcome => ({ status: 'failed', receiptId, error: publicError(code, retryable) });

interface Ready {
  readonly binding: ActionBinding;
  readonly prepared: PreparedExecution;
  readonly resultMapping: Mapping;
  readonly masks: Masks;
  readonly schema: JsonObject | undefined;
  readonly timeoutMs: number;
  readonly region: RegionTag | undefined;
}

/** Everything up to the point where the system would be called. Any rejection is a refusal at the binding stage. */
async function makeReady(deps: Deps, parts: Parts, scope: TenantScope, flow: Authorised): Promise<Ready> {
  const { action, tenant, args } = flow;
  const binding = await resolveBinding(deps, parts.bindings, scope, tenant, action);
  let argumentMapping: Mapping;
  let resultMapping: Mapping;
  let masks: Masks;
  try {
    argumentMapping = compileMapping(binding.argumentMapping);
    resultMapping = compileMapping(binding.resultMapping);
    // Rules that cannot be read hide nothing, so they stop the request before anything is fetched.
    masks = [...compileMasks(action.resultMasking), ...bindingMasks(binding)];
    checkMaskedSources(resultMapping, masks);
    // The same for a schema that says something nobody can check.
    if (action.resultSchema !== undefined && resultSchemaProblem(action.resultSchema) !== undefined) throw fail(ErrorCodes.BINDING_MISSING, 'result_schema_unusable');
  } catch {
    throw fail(ErrorCodes.BINDING_MISSING, 'binding_unusable');
  }
  const executor = parts.executors.get(binding.target.kind);
  if (!executor) throw fail(ErrorCodes.BINDING_MISSING, 'executor_missing');
  // Asked of every executor here, not left to each: one that does not say it can run as the caller is not asked to.
  if (own(binding.settings, 'runAs') === 'caller' && executor.runsAsCaller !== true) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'executor_cannot_run_as_caller');
  const permitted = (region: RegionTag | undefined): boolean => region === undefined || isRegionAllowed(tenant.residency, region);
  if (!permitted(binding.target.region)) throw fail(ErrorCodes.RESIDENCY_VIOLATION, 'target_region_not_allowed');
  const params = argumentMapping.length === 0 ? args : applyMapping(argumentMapping, args);
  const timeoutMs = Math.max(1, Math.min(typeof action.timeoutMs === 'number' && action.timeoutMs > 0 ? action.timeoutMs : deps.limits.defaultTimeoutMs, deps.limits.maxTimeoutMs));
  // One key per request and arguments: a system that takes it will not do the same thing twice.
  const idempotencyKey = `ameen-${keyOf(deps.crypto, tenant.id, flow.handle.record.requestId, flow.argumentHash.value)}`;
  const prepared = await executor.prepare(scope, { tenant, action, binding, args, params, actor: flow.envelope.actor, customer: flow.customer, idempotencyKey, timeoutMs, ...(flow.principal ? { principal: flow.principal } : {}) });
  // Whatever the executor found out about where the call goes is held to the tenant's regions here as well.
  if (!permitted(prepared.region)) {
    await release(prepared);
    throw fail(ErrorCodes.RESIDENCY_VIOLATION, 'target_region_not_allowed');
  }
  return { binding, prepared, resultMapping, masks, schema: action.resultSchema, timeoutMs, region: prepared.region ?? binding.target.region };
}

/** A call that was prepared and does not take place leaves nothing open behind it. */
const release = async (prepared: PreparedExecution): Promise<void> => void (await prepared.release?.().catch(() => undefined));

async function once(deps: Deps, prepared: PreparedExecution, timeoutMs: number): Promise<JsonValue> {
  const stop = new AbortController();
  const timer = new AbortController();
  const timeout = deps.wait(timeoutMs, timer.signal).then(() => {
    if (timer.signal.aborted) return new Promise<never>(() => undefined);
    stop.abort();
    throw fail(ErrorCodes.TIMEOUT, 'timeout');
  });
  try {
    const running = prepared.run(stop.signal);
    running.catch(() => undefined);
    return await Promise.race([running, timeout]);
  } finally {
    timer.abort();
  }
}

/** Runs the execution. Only a read that is safe to repeat is tried again, and only after a failure that can pass. */
async function run(deps: Deps, parts: Parts, action: ActionDef, prepared: PreparedExecution, timeoutMs: number): Promise<JsonValue> {
  const tries = action.access === 'read' && action.idempotent === true ? 1 + deps.limits.readRetries : 1;
  const report = (error?: unknown): void => {
    if (prepared.circuit === undefined) return;
    // A system that answered, even with a refusal or with something that cannot be used, is there. Only silence and breakage count against it.
    const down = error !== undefined && !isCompleted(error) && (!isPlatformError(error) || error.code === ErrorCodes.TIMEOUT || error.code === ErrorCodes.UNAVAILABLE);
    if (down) parts.breaker.failure(prepared.circuit);
    else parts.breaker.success(prepared.circuit);
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      const data = await once(deps, prepared, timeoutMs);
      report();
      return data;
    } catch (error) {
      if (attempt < tries && isPlatformError(error) && PASSING.includes(error.code)) {
        await deps.wait(deps.limits.retryDelayMs * attempt);
        continue;
      }
      report(error);
      throw error;
    }
  }
}

/**
 * The result as it may leave: mapped, masked, and within the size bound both before and after
 * masking, since a digest can be longer than what it stands for. Also the digest of the mapped
 * result before masking. With a mapping the rules are applied on both sides of it: values are
 * hidden in the system's answer, where they stay in their places, the mapping reads that answer
 * and carries hidden values along as they are, and the rules are applied again to what was mapped,
 * where a value that is hidden already is not masked a second time (./mask.ts).
 */
export function finish(deps: Pick<Deps, 'crypto' | 'limits'>, ready: Pick<Ready, 'resultMapping' | 'masks' | 'schema'>, raw: JsonValue): { readonly result: JsonValue; readonly resultHash: Digest } {
  const { resultMapping, masks, schema } = ready;
  const within = (value: unknown): void => {
    const size = jsonBytes(value);
    if (size === undefined) throw fail(ErrorCodes.UNAVAILABLE, 'result_not_json');
    if (size > deps.limits.maxResultBytes) throw fail(ErrorCodes.UNAVAILABLE, 'result_too_large');
  };
  const unmasked = resultMapping.length === 0 ? raw : applyMapping(resultMapping, raw);
  within(unmasked);
  // Checked as the action describes it: after the mapping, and before a mask turns a number into a text.
  if (schema !== undefined && !fitsResultSchema(schema, unmasked)) throw fail(ErrorCodes.UNAVAILABLE, 'result_not_as_described');
  const hidden = mark(deps.crypto, masks, raw);
  const result = reveal(resultMapping.length === 0 ? hidden : mark(deps.crypto, masks, mapTree(resultMapping, hidden)));
  within(result);
  return { result, resultHash: digestOf(deps.crypto, unmasked) };
}

export async function runAuthorised(deps: Deps, parts: Parts, scope: TenantScope, flow: Authorised): Promise<ActionOutcome> {
  const { action, envelope } = flow;
  const authorised: JsonObject = { action: actionPart(action), policy: flow.policy, ...(flow.confirmation ? { confirmation: flow.confirmation } : {}) } as unknown as JsonObject;
  let ready: Ready | undefined;
  const refuse = async (handle: RequestHandle, error: unknown): Promise<ActionOutcome> => {
    if (ready) await release(ready.prepared);
    const code = codeOf(error, BINDING_CODES);
    return settle(deps, scope, handle, envelope, refusedFields('binding', code, authorised), failedOutcome(code));
  };
  try {
    ready = await makeReady(deps, parts, scope, flow);
  } catch (error) {
    return refuse(flow.handle, error);
  }
  let handle: RequestHandle;
  const write = action.access === 'write';
  if (write) {
    try {
      // Noted before it starts, so that a write which is cut off is found and looked into, never repeated.
      await noteWrite(deps, scope, flow.handle, { envelope, authorised, execution: aboutExecution(ready) });
    } catch (error) {
      const taken = isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
      return refuse(flow.handle, fail(taken ? ErrorCodes.CONFLICT : ErrorCodes.UNAVAILABLE, taken ? 'request_taken' : 'record_unwritable'));
    }
  }
  try {
    // From here on the request's record says "executing". Whoever else holds this request finds that and does not start it again.
    handle = await advanceRequest(deps, scope, flow.handle, { state: 'executing' });
  } catch (error) {
    const taken = isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
    if (write) await clearNote(deps, scope, flow.handle);
    return refuse(flow.handle, fail(taken ? ErrorCodes.CONFLICT : ErrorCodes.UNAVAILABLE, taken ? 'request_taken' : 'record_unwritable'));
  }
  if (write) {
    try {
      // Record, then act: a write is not started unless the ledger already says that it is about to be.
      await deps.ledger.append(scope, { type: 'action.execution.started', actor: envelope.actor, subject: `action:${action.id}`.slice(0, 512), data: { requestId: handle.record.requestId, argumentHash: deps.crypto.formatDigest(flow.argumentHash), target: ready.prepared.target }, occurredAt: iso(deps.clock.now()) });
    } catch {
      await clearNote(deps, scope, handle);
      return refuse(handle, fail(ErrorCodes.UNAVAILABLE, 'record_unwritable'));
    }
  }
  const outcome = await execute(deps, parts, scope, flow, ready, handle, authorised);
  if (write) await (outcome.status === 'failed' && outcome.error.code === ErrorCodes.OUTCOME_UNKNOWN ? markUnknown(deps, scope, handle) : clearNote(deps, scope, handle));
  return outcome;
}

/** Where a call goes, as every receipt of it states. */
function aboutExecution({ binding, prepared, region }: Ready): JsonObject {
  return { kind: binding.target.kind, target: prepared.target, bindingSource: binding.source, bindingVersion: binding.version, ...(region === undefined ? {} : { region }) };
}

async function execute(deps: Deps, parts: Parts, scope: TenantScope, flow: Authorised, ready: Ready, handle: RequestHandle, authorised: JsonObject): Promise<ActionOutcome> {
  const { action, envelope } = flow;
  const { prepared } = ready;
  const startedAt = iso(deps.clock.now());
  const executionOf = (): JsonObject => ({ ...aboutExecution(ready), startedAt, finishedAt: iso(deps.clock.now()) });
  const write = action.access === 'write';
  let finished: ReturnType<typeof finish>;
  let execution: JsonObject;
  try {
    let raw: JsonValue;
    try {
      raw = await watchExecution(deps.telemetry, action, ready.binding.target.kind, () => run(deps, parts, action, prepared, ready.timeoutMs));
    } catch (error) {
      if (write && isCompleted(error)) throw error;
      // A write that was refused by the system did not happen. One that ended any other way may have: nobody said.
      // It is recorded as not known, never as a failure that could be tried again.
      const code = write && UNSETTLED.includes(codeOf(error, EXECUTION_CODES)) ? ErrorCodes.OUTCOME_UNKNOWN : codeOf(error, EXECUTION_CODES);
      return settle(deps, scope, handle, envelope, { stage: 'execution', outcome: 'failed', errorCode: code, ...authorised, execution: executionOf() }, failedOutcome(code, !write));
    }
    execution = executionOf();
    finished = finish(deps, ready, raw);
  } catch (error) {
    execution = executionOf();
    if (!write) return settle(deps, scope, handle, envelope, { stage: 'execution', outcome: 'failed', errorCode: ErrorCodes.UNAVAILABLE, ...authorised, execution }, failedOutcome(ErrorCodes.UNAVAILABLE));
    // The write was carried out; only its answer cannot be used. Saying "failed" would invite doing it again.
    const marker: JsonValue = { omitted: reasonOf(error) };
    finished = { result: marker, resultHash: digestOf(deps.crypto, marker) };
  }
  const { result, resultHash } = finished;
  return settle(deps, scope, handle, envelope, { stage: 'execution', outcome: 'executed', ...authorised, execution, resultHash } as unknown as JsonObject, (receiptId) => ({ status: 'executed', receiptId, result }));
}
