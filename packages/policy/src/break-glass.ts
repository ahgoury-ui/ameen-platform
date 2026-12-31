/**
 * Break-glass: in an emergency, the maker of a change may go ahead without a second person. It
 * replaces the wait and nothing else. The maker still needs the permission to make the change and
 * the permission to break glass; the change is still of a registered kind that admits it, still the
 * exact content of the request, and still validated when it is applied. A grant names its reason
 * and runs out. Opening one and every use of one are written to the ledger first: if the record
 * cannot be written, nothing happens.
 */
import { ErrorCodes, PlatformError, canonicalJson, type ActorRef, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import type { ApprovalInternals, ChangeRequest } from './approvals.js';
import { actorOf, checkedText, conflict, forbidden, invalid, isConflict, iso, personsOf, record, recordQuietly, type PolicyDeps } from './common.js';

export const GRANTS = 'policy.break-glass';
export const BREAK_GLASS_PERMISSION = 'break_glass.use';
export const REVIEW_PERMISSION = 'break_glass.review';

export interface BreakGlassGrant {
  readonly id: string;
  readonly by: ActorRef;
  /** The one kind of change the grant is for. */
  readonly kind: string;
  /** When set, the one subject it is for. */
  readonly subject?: string;
  readonly reason: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly maxUses: number;
  readonly uses: number;
  readonly closedAt?: string;
  /** `due` from the first use on, until someone else has looked at it. */
  readonly review?: 'due' | 'done';
  readonly reviewed?: { readonly by: ActorRef; readonly at: string; readonly justified: boolean; readonly note: string };
}

export interface BreakGlassOptions {
  /** How long a grant lasts when not said. Default 60 minutes. */
  readonly defaultMs?: number;
  /** The longest a grant may last. Default 4 hours. */
  readonly maxMs?: number;
}

export interface OpenInput {
  readonly principal: Principal;
  readonly kind: string;
  readonly subject?: string;
  /** Why the wait cannot be afforded: at least 10 characters. */
  readonly reason: string;
  readonly expiresInMs?: number;
  /** How many changes it may cover, 1 to 10. Default 1. */
  readonly maxUses?: number;
}

export interface BreakGlass {
  open(scope: TenantScope, input: OpenInput): Promise<BreakGlassGrant>;
  /** Marks the holder's own pending change approved under the grant. The change is then applied like any approved change. */
  use(scope: TenantScope, grantId: string, input: { readonly principal: Principal; readonly changeId: string }): Promise<ChangeRequest>;
  close(scope: TenantScope, grantId: string, principal: Principal): Promise<BreakGlassGrant>;
  get(scope: TenantScope, grantId: string): Promise<BreakGlassGrant | undefined>;
  /** Newest first. `review: 'due'`: the queue of uses nobody else has looked at yet. */
  list(scope: TenantScope, options?: { readonly review?: 'due' | 'done'; readonly limit?: number; readonly cursor?: string }): Promise<{ readonly items: readonly BreakGlassGrant[]; readonly cursor?: string }>;
  /** Says afterwards whether the uses of a grant were justified. Needs `break_glass.review`, and a member of staff other than the one who broke glass. The grant must be over. */
  review(scope: TenantScope, grantId: string, input: { readonly principal: Principal; readonly justified: boolean; readonly note: string }): Promise<BreakGlassGrant>;
}

const MINUTE = 60_000;
const MAX_USES = 10;

interface Context {
  readonly deps: PolicyDeps;
  readonly approvals: ApprovalInternals;
  readonly defaultMs: number;
  readonly maxMs: number;
}

async function refuse({ deps }: Context, scope: TenantScope, actor: ActorRef, subject: string, reason: string, detail: string): Promise<never> {
  await recordQuietly(deps, scope, 'break_glass.refused', actor, subject, { reason });
  throw forbidden(detail, reason);
}

async function read({ deps }: Context, scope: TenantScope, id: string): Promise<{ grant: BreakGlassGrant; version: number }> {
  const found = typeof id === 'string' && id.length > 0 && id.length <= 128 ? await deps.storage.documents.get<JsonObject>(scope, GRANTS, id) : undefined;
  if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no such break-glass grant');
  return { grant: found.value as unknown as BreakGlassGrant, version: found.version };
}

const toJson = (grant: BreakGlassGrant): JsonObject => JSON.parse(canonicalJson(grant)) as JsonObject;

async function open(context: Context, scope: TenantScope, input: OpenInput): Promise<BreakGlassGrant> {
  const { deps } = context;
  const by = actorOf(input.principal);
  await deps.identity.authorize(scope, input.principal, BREAK_GLASS_PERMISSION);
  if (input.principal.kind !== 'staff') await refuse(context, scope, by, 'break-glass', 'holder_not_staff', 'only a member of staff can break glass');
  const kind = context.approvals.kindOf(input.kind);
  if (!kind.breakGlass) await refuse(context, scope, by, `kind:${kind.kind}`, 'kind_excluded', 'this kind of change always needs a second person');
  await deps.identity.authorize(scope, input.principal, kind.proposePermission);
  const reason = checkedText(input.reason, 'reason', 10, 2000);
  const lasts = input.expiresInMs ?? context.defaultMs;
  if (!Number.isSafeInteger(lasts) || lasts < MINUTE || lasts > context.maxMs) throw invalid(`a break-glass grant lasts from one minute to ${context.maxMs / MINUTE} minutes`);
  const maxUses = input.maxUses ?? 1;
  if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > MAX_USES) throw invalid(`a break-glass grant covers 1 to ${MAX_USES} changes`);
  const now = deps.clock.now();
  const grant: BreakGlassGrant = {
    id: deps.ids.next('bg'),
    by,
    kind: kind.kind,
    ...(input.subject === undefined ? {} : { subject: checkedText(input.subject, 'subject', 1, 256) }),
    reason,
    createdAt: iso(now),
    expiresAt: iso(now + lasts),
    maxUses,
    uses: 0,
  };
  await record(deps, scope, 'break_glass.opened', by, `break-glass:${grant.id}`, { id: grant.id, kind: grant.kind, subject: grant.subject ?? null, reason, expiresAt: grant.expiresAt, maxUses });
  await deps.storage.documents.put(scope, GRANTS, grant.id, toJson(grant), { ifVersion: 0 });
  return grant;
}

/** Why this grant cannot cover this change for this person now; `undefined` when it can. */
function obstacle(grant: BreakGlassGrant, change: ChangeRequest, holder: ActorRef, now: number): [reason: string, detail: string] | undefined {
  if (grant.by.id !== holder.id) return ['not_the_holder', 'a break-glass grant can be used only by the person who opened it'];
  if (grant.closedAt !== undefined) return ['grant_closed', 'this break-glass grant was closed'];
  if (now >= Date.parse(grant.expiresAt)) return ['grant_expired', 'this break-glass grant has expired'];
  if (grant.uses >= grant.maxUses) return ['grant_used_up', 'this break-glass grant has been used'];
  if (grant.kind !== change.kind || (grant.subject !== undefined && grant.subject !== change.subject)) return ['grant_does_not_cover', 'this break-glass grant is for another change'];
  if (change.maker.id !== holder.id) return ['not_own_change', "break-glass covers the holder's own change; another person's change is decided in the normal way"];
  return undefined;
}

async function use(context: Context, scope: TenantScope, grantId: string, input: { readonly principal: Principal; readonly changeId: string }): Promise<ChangeRequest> {
  const { deps, approvals } = context;
  const holder = actorOf(input.principal);
  await deps.identity.authorize(scope, input.principal, BREAK_GLASS_PERMISSION);
  const { grant, version } = await read(context, scope, grantId);
  const change = await approvals.pending(scope, input.changeId);
  const kind = approvals.kindOf(change.kind);
  await deps.identity.authorize(scope, input.principal, kind.proposePermission);
  const blocked = kind.breakGlass ? obstacle(grant, change, holder, deps.clock.now()) : (['kind_excluded', 'this kind of change always needs a second person'] as const);
  if (blocked) await refuse(context, scope, holder, `break-glass:${grant.id}`, blocked[0], blocked[1]);
  await kind.ready?.(scope, input.principal, change.payload);
  // The record comes first. If it cannot be written, the grant is untouched and the change stays pending.
  const facts = { grant: grant.id, change: change.id, kind: change.kind, payloadDigest: change.payloadDigest, reason: grant.reason, expiresAt: grant.expiresAt };
  const { sequence } = await record(deps, scope, 'break_glass.used', holder, `change:${change.id}`, facts);
  try {
    await deps.storage.documents.put(scope, GRANTS, grant.id, toJson({ ...grant, uses: grant.uses + 1, review: 'due' }), { ifVersion: version });
  } catch (error) {
    if (isConflict(error)) await recordQuietly(deps, scope, 'break_glass.record_void', holder, `change:${change.id}`, { grant: grant.id, record: sequence });
    throw error;
  }
  // The approval lasts as long as the grant and no longer: an emergency that is over does not leave a change waiting to be applied.
  return approvals.approveWithout(scope, change.id, { by: holder, at: iso(deps.clock.now()), approved: true, breakGlassId: grant.id, record: sequence }, Date.parse(grant.expiresAt));
}

/**
 * Checked each time a change is about to be applied. One that was approved by break-glass is
 * applied by the holder of the grant, while the grant is open and has not run out, and while the
 * holder still may break glass.
 */
async function guard(context: Context, scope: TenantScope, change: ChangeRequest, by: Principal): Promise<void> {
  const grantId = change.decision?.breakGlassId;
  if (grantId === undefined) return;
  const actor = actorOf(by);
  const { grant } = await read(context, scope, grantId);
  const blocked: [string, string] | undefined =
    grant.by.id !== by.id || by.kind !== 'staff' ? ['not_the_holder', 'a change approved by break-glass is applied by the person who broke glass']
    : grant.closedAt !== undefined ? ['grant_closed', 'this break-glass grant was closed']
    : context.deps.clock.now() >= Date.parse(grant.expiresAt) ? ['grant_expired', 'this break-glass grant has expired']
    : undefined;
  if (blocked) await refuse(context, scope, actor, `change:${change.id}`, blocked[0], blocked[1]);
  await context.deps.identity.authorize(scope, by, BREAK_GLASS_PERMISSION);
}

async function close(context: Context, scope: TenantScope, grantId: string, principal: Principal): Promise<BreakGlassGrant> {
  const { deps } = context;
  const { grant, version } = await read(context, scope, grantId);
  // The holder, or anyone who could have opened one, may close it.
  if (grant.by.id !== principal.id) await deps.identity.authorize(scope, principal, BREAK_GLASS_PERMISSION);
  if (grant.closedAt !== undefined) throw conflict('this break-glass grant is already closed');
  const closed: BreakGlassGrant = { ...grant, closedAt: iso(deps.clock.now()) };
  await record(deps, scope, 'break_glass.closed', actorOf(principal), `break-glass:${grant.id}`, { id: grant.id, uses: grant.uses });
  await deps.storage.documents.put(scope, GRANTS, grant.id, toJson(closed), { ifVersion: version });
  return closed;
}

const isOver = (grant: BreakGlassGrant, now: number): boolean => grant.closedAt !== undefined || grant.uses >= grant.maxUses || now >= Date.parse(grant.expiresAt);

async function review(context: Context, scope: TenantScope, grantId: string, input: Parameters<BreakGlass['review']>[2]): Promise<BreakGlassGrant> {
  const { deps } = context;
  const { principal, justified } = input;
  await deps.identity.authorize(scope, principal, REVIEW_PERMISSION);
  const { grant, version } = await read(context, scope, grantId);
  const by = actorOf(principal);
  if (principal.kind !== 'staff') await refuse(context, scope, by, `break-glass:${grant.id}`, 'reviewer_not_staff', 'only a member of staff can review a use of break-glass');
  const holders = [grant.by.id, ...(grant.by.onBehalfOf ? [grant.by.onBehalfOf.id] : [])];
  if (personsOf(principal).some((person) => holders.includes(person))) await refuse(context, scope, by, `break-glass:${grant.id}`, 'self_review', 'the person who broke glass cannot review it');
  if (typeof justified !== 'boolean') throw invalid('justified must be true or false');
  const note = checkedText(input.note, 'note', 1, 2000);
  if (grant.review !== 'due') throw conflict(grant.review === 'done' ? 'this break-glass grant has been reviewed' : 'this break-glass grant has not been used');
  if (!isOver(grant, deps.clock.now())) throw conflict('this break-glass grant can still be used; it is reviewed when it is over');
  const reviewed: BreakGlassGrant = { ...grant, review: 'done', reviewed: { by, at: iso(deps.clock.now()), justified, note } };
  await record(deps, scope, 'break_glass.reviewed', by, `break-glass:${grant.id}`, { id: grant.id, justified, note, uses: grant.uses });
  await deps.storage.documents.put(scope, GRANTS, grant.id, toJson(reviewed), { ifVersion: version });
  return reviewed;
}

export function createBreakGlass(deps: PolicyDeps, approvals: ApprovalInternals, options: BreakGlassOptions = {}): BreakGlass {
  const maxMs = options.maxMs ?? 240 * MINUTE;
  const context: Context = { deps, approvals, defaultMs: Math.min(options.defaultMs ?? 60 * MINUTE, maxMs), maxMs };
  approvals.guardApply((scope, change, by) => guard(context, scope, change, by));
  return {
    open: (scope, input) => open(context, scope, input),
    use: (scope, grantId, input) => use(context, scope, grantId, input),
    close: (scope, grantId, principal) => close(context, scope, grantId, principal),
    review: (scope, grantId, input) => review(context, scope, grantId, input),
    async list(scope, { review: state, limit = 50, cursor } = {}) {
      const page = await deps.storage.documents.query<JsonObject>(scope, GRANTS, { ...(state === undefined ? {} : { where: { review: state } }), orderBy: { field: 'createdAt', direction: 'desc' }, limit, ...(cursor === undefined ? {} : { cursor }) });
      return { items: page.items.map(({ value }) => value as unknown as BreakGlassGrant), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    get: async (scope, grantId) => (await deps.storage.documents.get<JsonObject>(scope, GRANTS, grantId))?.value as unknown as BreakGlassGrant | undefined,
  };
}
