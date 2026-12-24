/**
 * Maker–checker. A change of a registered kind does not take effect when it is asked for: it waits
 * as a request until a second person approves it, and what is then applied is exactly the content
 * that was approved, held by its digest. Every step is written to the ledger before it takes effect.
 */
import { ErrorCodes, PlatformError, canonicalJson, type ActorRef, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { actorOf, checkedText, conflict, digestOf, forbidden, invalid, isConflict, iso, record, recordQuietly, type PolicyDeps } from './common.js';

export const CHANGES = 'policy.changes';

export type ChangeStatus = 'pending' | 'approved' | 'rejected' | 'applying' | 'applied' | 'failed' | 'expired';

export interface ChangeDecision {
  readonly by: ActorRef;
  readonly at: string;
  readonly approved: boolean;
  readonly note?: string;
  /** Set when no second person approved: the break-glass grant the maker used instead. */
  readonly breakGlassId?: string;
  /** Sequence of the ledger record of this decision. A decision record the request does not name took no effect. */
  readonly record: number;
}

export interface ChangeRequest {
  readonly id: string;
  readonly kind: string;
  readonly subject: string;
  readonly payload: JsonObject;
  /** `sha-256:` digest of the canonical JSON of `payload`, taken when the request was made. */
  readonly payloadDigest: string;
  readonly reason: string;
  readonly maker: ActorRef;
  readonly status: ChangeStatus;
  readonly createdAt: string;
  /** A request nobody decided by then can no longer be approved. */
  readonly expiresAt: string;
  readonly decision?: ChangeDecision;
  /** An approved change not applied by then can no longer be applied. */
  readonly applyBy?: string;
  readonly appliedAt?: string;
  readonly appliedBy?: ActorRef;
  /** Error code of a failed application. */
  readonly failure?: string;
}

export interface AppliedChange {
  readonly id: string;
  readonly subject: string;
  readonly payload: JsonObject;
  readonly appliedBy: ActorRef;
}

/** A kind of change that needs a second person, and how it is carried out once approved. */
export interface ChangeKind {
  readonly kind: string;
  readonly proposePermission: string;
  readonly approvePermission: string;
  /** Whether break-glass may stand in for the second person. */
  readonly breakGlass: boolean;
  apply(scope: TenantScope, change: AppliedChange): Promise<void>;
}

export interface ApprovalOptions {
  /** How long a request waits for a decision. Default 7 days. */
  readonly pendingMs?: number;
  /** How long an approved change may wait to be applied. Default 7 days. */
  readonly applyWithinMs?: number;
}

export interface SubmitInput {
  readonly kind: string;
  readonly subject: string;
  readonly payload: JsonObject;
  readonly reason: string;
  readonly maker: Principal;
  /** The person an agent or a service makes the request for. That person cannot approve it either. */
  readonly onBehalfOf?: { readonly kind: ActorRef['kind']; readonly id: string };
}

export interface Approvals {
  /** Called at composition, once per kind. */
  register(kind: ChangeKind): void;
  submit(scope: TenantScope, input: SubmitInput): Promise<ChangeRequest>;
  /** Approves or rejects. `forbidden` unless the checker is a member of staff other than the maker and whoever the maker acted for. */
  decide(scope: TenantScope, id: string, input: DecideInput): Promise<ChangeRequest>;
  /** Carries out an approved change, once. */
  apply(scope: TenantScope, id: string, input: { readonly by: Principal }): Promise<ChangeRequest>;
  get(scope: TenantScope, id: string): Promise<ChangeRequest | undefined>;
  list(scope: TenantScope, options?: { readonly status?: ChangeStatus; readonly limit?: number; readonly cursor?: string }): Promise<{ readonly items: readonly ChangeRequest[]; readonly cursor?: string }>;
}

export interface DecideInput {
  readonly checker: Principal;
  readonly approve: boolean;
  readonly note?: string;
}

/** What break-glass needs beyond the public interface. Never handed out of the package. */
export interface ApprovalInternals extends Approvals {
  kindOf(name: string): ChangeKind;
  /** The pending change, checked: it exists, has not expired and still holds the content it was made with. */
  pending(scope: TenantScope, id: string): Promise<ChangeRequest>;
  /** Marks a pending change approved with no second person, after the caller has recorded the use. */
  approveWithout(scope: TenantScope, id: string, decision: ChangeDecision): Promise<ChangeRequest>;
}

const DAY = 86_400_000;
const KIND_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){0,5}$/;
const MAX_PAYLOAD_CHARS = 262_144;

/** The people behind an actor: the actor, and whoever it acts for. */
const personsOf = (actor: ActorRef): string[] => (actor.onBehalfOf ? [actor.id, actor.onBehalfOf.id] : [actor.id]);

interface Context {
  readonly deps: PolicyDeps;
  readonly kinds: Map<string, ChangeKind>;
  readonly pendingMs: number;
  readonly applyWithinMs: number;
}

interface Found {
  readonly change: ChangeRequest;
  readonly version: number;
}

function kindOf(context: Context, name: string): ChangeKind {
  const kind = context.kinds.get(name);
  if (!kind) throw invalid('this kind of change is not registered');
  return kind;
}

async function read({ deps }: Context, scope: TenantScope, id: string): Promise<Found> {
  const found = typeof id === 'string' && id.length > 0 && id.length <= 128 ? await deps.storage.documents.get<JsonObject>(scope, CHANGES, id) : undefined;
  if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no such change request');
  return { change: found.value as unknown as ChangeRequest, version: found.version };
}

/** Writes the next state only if nobody changed the request since it was read. */
async function write({ deps }: Context, scope: TenantScope, change: ChangeRequest, version: number): Promise<ChangeRequest> {
  await deps.storage.documents.put(scope, CHANGES, change.id, JSON.parse(canonicalJson(change)) as JsonObject, { ifVersion: version });
  return change;
}

/** Refuses a request whose stored content is no longer the content its digest names. */
function assertIntact({ deps }: Context, change: ChangeRequest): void {
  if (digestOf(deps.crypto, change.payload) !== change.payloadDigest) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the content of this change request is not the content it was made with');
}

async function expire(context: Context, scope: TenantScope, { change, version }: Found, actor: ActorRef): Promise<never> {
  await recordQuietly(context.deps, scope, 'approval.expired', actor, `change:${change.id}`, { id: change.id, kind: change.kind, was: change.status });
  await write(context, scope, { ...change, status: 'expired' }, version).catch(() => undefined);
  throw conflict('this change request has expired');
}

async function pendingChange(context: Context, scope: TenantScope, id: string, actor: ActorRef): Promise<Found> {
  const found = await read(context, scope, id);
  if (found.change.status !== 'pending') throw conflict(`this change request is ${found.change.status}, not pending`);
  if (context.deps.clock.now() >= Date.parse(found.change.expiresAt)) await expire(context, scope, found, actor);
  assertIntact(context, found.change);
  return found;
}

async function refuse({ deps }: Context, scope: TenantScope, change: ChangeRequest, actor: ActorRef, reason: string, detail: string): Promise<never> {
  await recordQuietly(deps, scope, 'approval.refused', actor, `change:${change.id}`, { id: change.id, kind: change.kind, reason });
  throw forbidden(detail, reason);
}

/** Writes a state whose ledger record already exists; if someone else got there first, says so in the ledger. */
async function settle(context: Context, scope: TenantScope, next: ChangeRequest, version: number, actor: ActorRef, sequence: number): Promise<ChangeRequest> {
  try {
    return await write(context, scope, next, version);
  } catch (error) {
    if (isConflict(error)) await recordQuietly(context.deps, scope, 'approval.record_void', actor, `change:${next.id}`, { id: next.id, record: sequence });
    throw error;
  }
}

async function submit(context: Context, scope: TenantScope, input: SubmitInput): Promise<ChangeRequest> {
  const { deps } = context;
  const kind = kindOf(context, input.kind);
  await deps.identity.authorize(scope, input.maker, kind.proposePermission);
  const payloadText = canonicalJson(input.payload);
  if (payloadText.length > MAX_PAYLOAD_CHARS || !payloadText.startsWith('{')) throw invalid(`the content of a change is a JSON object of at most ${MAX_PAYLOAD_CHARS} characters`);
  const now = deps.clock.now();
  const change: ChangeRequest = {
    id: deps.ids.next('chg'),
    kind: kind.kind,
    subject: checkedText(input.subject, 'subject', 1, 256),
    payload: JSON.parse(payloadText) as JsonObject,
    payloadDigest: digestOf(deps.crypto, input.payload),
    reason: checkedText(input.reason, 'reason', 1, 2000),
    maker: actorOf(input.maker, input.onBehalfOf),
    status: 'pending',
    createdAt: iso(now),
    expiresAt: iso(now + context.pendingMs),
  };
  await record(deps, scope, 'approval.submitted', change.maker, `change:${change.id}`, { id: change.id, kind: change.kind, subject: change.subject, payloadDigest: change.payloadDigest, expiresAt: change.expiresAt });
  return write(context, scope, change, 0);
}

async function decide(context: Context, scope: TenantScope, id: string, input: DecideInput): Promise<ChangeRequest> {
  const { deps } = context;
  const checker = actorOf(input.checker);
  const peek = await read(context, scope, id);
  await deps.identity.authorize(scope, input.checker, kindOf(context, peek.change.kind).approvePermission);
  // A decision is a person's: an agent, a service or the system cannot give it, whoever it says it acts for.
  if (input.checker.kind !== 'staff') await refuse(context, scope, peek.change, checker, 'checker_not_staff', 'only a member of staff can decide a change request');
  if (personsOf(peek.change.maker).includes(checker.id)) await refuse(context, scope, peek.change, checker, 'self_approval', 'the person who asked for a change, or for whom it was asked, cannot decide it');
  const { change, version } = await pendingChange(context, scope, id, checker);
  const note = input.note === undefined ? undefined : checkedText(input.note, 'note', 1, 2000);
  const at = deps.clock.now();
  const type = input.approve ? 'approval.approved' : 'approval.rejected';
  const { sequence } = await record(deps, scope, type, checker, `change:${id}`, { id, kind: change.kind, payloadDigest: change.payloadDigest, maker: change.maker as unknown as JsonObject });
  const decision: ChangeDecision = { by: checker, at: iso(at), approved: input.approve, record: sequence, ...(note === undefined ? {} : { note }) };
  const next: ChangeRequest = { ...change, status: input.approve ? 'approved' : 'rejected', decision, ...(input.approve ? { applyBy: iso(at + context.applyWithinMs) } : {}) };
  return settle(context, scope, next, version, checker, sequence);
}

async function apply(context: Context, scope: TenantScope, id: string, input: { readonly by: Principal }): Promise<ChangeRequest> {
  const { deps } = context;
  const by = actorOf(input.by);
  const found = await read(context, scope, id);
  const { change, version } = found;
  const kind = kindOf(context, change.kind);
  await deps.identity.authorize(scope, input.by, kind.proposePermission);
  if (change.status !== 'approved' || change.decision?.approved !== true) throw conflict(`this change request is ${change.status}, not approved`);
  if (change.applyBy === undefined || deps.clock.now() >= Date.parse(change.applyBy)) await expire(context, scope, found, by);
  assertIntact(context, change);
  const facts = { id, kind: change.kind, payloadDigest: change.payloadDigest };
  const started = await record(deps, scope, 'approval.applying', by, `change:${id}`, facts);
  const applying = await settle(context, scope, { ...change, status: 'applying', appliedBy: by }, version, by, started.sequence);
  try {
    await kind.apply(scope, { id, subject: change.subject, payload: change.payload, appliedBy: by });
  } catch (error) {
    const failure = error instanceof PlatformError ? error.code : ErrorCodes.INTERNAL;
    await recordQuietly(deps, scope, 'approval.apply_failed', by, `change:${id}`, { ...facts, failure });
    await write(context, scope, { ...applying, status: 'failed', failure }, version + 1).catch(() => undefined);
    throw error;
  }
  const applied = await write(context, scope, { ...applying, status: 'applied', appliedAt: iso(deps.clock.now()) }, version + 1);
  await record(deps, scope, 'approval.applied', by, `change:${id}`, facts);
  return applied;
}

async function list({ deps }: Context, scope: TenantScope, options: Parameters<Approvals['list']>[1] = {}): ReturnType<Approvals['list']> {
  const { status, limit = 50, cursor } = options;
  const page = await deps.storage.documents.query<JsonObject>(scope, CHANGES, { ...(status ? { where: { status } } : {}), orderBy: { field: 'createdAt', direction: 'desc' }, limit, ...(cursor === undefined ? {} : { cursor }) });
  return { items: page.items.map((item) => item.value as unknown as ChangeRequest), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
}

export function createApprovals(deps: PolicyDeps, options: ApprovalOptions = {}): ApprovalInternals {
  const context: Context = { deps, kinds: new Map(), pendingMs: options.pendingMs ?? 7 * DAY, applyWithinMs: options.applyWithinMs ?? 7 * DAY };
  return {
    register(kind) {
      if (!KIND_PATTERN.test(kind.kind)) throw invalid('a change kind is a dotted lowercase name');
      if (context.kinds.has(kind.kind)) throw conflict('this kind of change is already registered');
      context.kinds.set(kind.kind, kind);
    },
    kindOf: (name) => kindOf(context, name),
    submit: (scope, input) => submit(context, scope, input),
    decide: (scope, id, input) => decide(context, scope, id, input),
    apply: (scope, id, input) => apply(context, scope, id, input),
    get: async (scope, id) => (await deps.storage.documents.get<JsonObject>(scope, CHANGES, id))?.value as unknown as ChangeRequest | undefined,
    list: (scope, options_) => list(context, scope, options_),
    pending: async (scope, id) => (await pendingChange(context, scope, id, { kind: 'system', id: 'policy' })).change,
    async approveWithout(scope, id, decision) {
      const { change, version } = await pendingChange(context, scope, id, decision.by);
      return settle(context, scope, { ...change, status: 'approved', decision, applyBy: iso(deps.clock.now() + context.applyWithinMs) }, version, decision.by, decision.record);
    },
  };
}
