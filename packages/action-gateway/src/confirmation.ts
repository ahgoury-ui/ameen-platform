/**
 * Pending actions and their confirmation tokens. A token is 32 random bytes from the crypto
 * registry and is never stored: the pending action is kept under the token's digest, in the
 * tenant's own storage, so a token of another tenant finds nothing. What the token stands for
 * (customer, session, channel, action, arguments, the decision, expiry) is in the record and held
 * together by a seal; an answer is accepted only when all of it matches, once.
 */
import { ErrorCodes, isPlatformError, type ActionDef, type ActorRef, type AuthLevel, type AutonomyLevel, type ChannelRef, type Digest, type JsonObject, type ReceiptAction, type ReceiptPolicy, type TenantId, type TenantScope } from '@ameen/kernel';
import { digestOf, iso, isRecord, sameDigest } from './common.js';
import { mayStay, note, type About } from './personal.js';
import type { Deps } from './types.js';

/** Key-value namespace: digest of a confirmation token to the pending action. */
export const PENDING = 'actions.pending';
const TOKEN_PREFIX = 'cfm_';

export type ConfirmationMethod = 'customer_confirmation' | 'dual_control';

export interface PendingAction {
  readonly state: 'pending' | 'used';
  /** Whether the answer that used it was a yes. */
  readonly accepted?: boolean;
  readonly requestId: string;
  /** Where the request's record is. */
  readonly requestKey: string;
  readonly idempotencyKey: string;
  /** The receipt that issued the token. */
  readonly receiptId: string;
  readonly tokenHash: Digest;
  /** The action as it was when the customer was asked. */
  readonly action: ReceiptAction;
  /** The checked arguments the action will run with. */
  readonly args: JsonObject;
  /** Digest of the arguments as they were received, as on every receipt of the request. */
  readonly argumentHash: Digest;
  readonly actor: ActorRef;
  readonly customerId?: string;
  /** The customer's level when the request was made. Under dual control the customer is not there when the answer comes. */
  readonly authLevel: AuthLevel;
  readonly channel: ChannelRef;
  readonly sessionId: string;
  readonly strategyLevel: AutonomyLevel;
  readonly method: ConfirmationMethod;
  /** Everyone the request counts as. Under dual control none of them may approve. */
  readonly persons: readonly string[];
  readonly policy: ReceiptPolicy<'confirm'>;
  readonly createdAt: string;
  readonly expiresAt: string;
  /** Digest over the tenant and every field above except `state` and `accepted`. */
  readonly seal: Digest;
}

export interface FoundPending {
  readonly tokenHash: Digest;
  readonly entry?: { readonly version: number; readonly pending: PendingAction };
}

export type NewPending = Omit<PendingAction, 'state' | 'tokenHash' | 'seal' | 'accepted'>;

/**
 * What the seal covers: the tenant and every field of the record except the seal itself and the two
 * that say whether it was used. Change any of it in storage, or add to it, and the answer no longer matches.
 */
function sealOf(deps: Deps, tenantId: TenantId, pending: Omit<PendingAction, 'seal' | 'state' | 'accepted'>): Digest {
  const { seal: _seal, state: _state, accepted: _accepted, ...sealed } = pending as PendingAction;
  return digestOf(deps.crypto, { tenantId, ...sealed, customerId: sealed.customerId ?? null });
}

export function hashToken(deps: Deps, token: unknown): Digest {
  return deps.crypto.hash('sha-256', typeof token === 'string' ? token : '');
}

/** Stores a pending action and returns its token. The token exists only in the return value. */
export async function createPending(deps: Deps, scope: TenantScope, tenantId: TenantId, input: NewPending, about: About): Promise<{ readonly token: string; readonly pending: PendingAction }> {
  const token = `${TOKEN_PREFIX}${deps.crypto.randomToken(32)}`;
  const tokenHash = hashToken(deps, token);
  const unsealed = { ...input, tokenHash };
  const pending: PendingAction = { ...unsealed, state: 'pending', seal: sealOf(deps, tenantId, unsealed) };
  const ttlMs = Math.max(1, Date.parse(input.expiresAt) - deps.clock.now()) + deps.limits.pendingGraceMs;
  await note(deps, scope, about, 'p', tokenHash.value, ttlMs);
  await deps.storage.kv.set(scope, PENDING, tokenHash.value, pending as unknown as JsonObject, { ifVersion: 0, ttlMs });
  await mayStay(deps, scope, about, () => discardPending(deps, scope, pending));
  return { token, pending };
}

/** Removes a pending action whose token was never handed out. */
export async function discardPending(deps: Deps, scope: TenantScope, pending: PendingAction): Promise<void> {
  await deps.storage.kv.delete(scope, PENDING, pending.tokenHash.value).catch(() => false);
}

/**
 * The pending action a token stands for in this tenant. `entry` is absent when there is none, and
 * also when what is stored is not a pending action whose seal holds for this tenant and this token:
 * a record that was copied, moved or edited matches nothing.
 */
export async function findPending(deps: Deps, scope: TenantScope, tenantId: TenantId, token: unknown): Promise<FoundPending> {
  const tokenHash = hashToken(deps, token);
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX) || token.length > 128) return { tokenHash };
  return findByDigest(deps, scope, tenantId, tokenHash.value);
}

/** The same by the digest of the token, which is where it is stored. For staff, who are never given a token. */
export async function findByDigest(deps: Deps, scope: TenantScope, tenantId: TenantId, digest: string): Promise<FoundPending> {
  const tokenHash: Digest = { ...hashToken(deps, ''), value: digest };
  const stored = await deps.storage.kv.get(scope, PENDING, tokenHash.value);
  const pending = stored?.value as unknown as PendingAction | undefined;
  if (!stored || !isRecord(pending) || !isRecord(pending.policy) || !isRecord(pending.action) || !isRecord(pending.args) || !Array.isArray(pending.persons)) return { tokenHash };
  if (!sameDigest(deps.crypto, pending.tokenHash, tokenHash) || !sameDigest(deps.crypto, pending.seal, sealOf(deps, tenantId, pending))) return { tokenHash };
  return { tokenHash, entry: { version: stored.version, pending } };
}

export type Use = 'used' | 'taken' | 'expired';

/**
 * Uses the token up: one caller succeeds, on any node, because the record is written over the
 * version that was read; everyone else is told `taken`. A yes counts only while the pending action
 * has not expired, and that is looked at here, where the token is used, not where the answer
 * arrived: once before the write, and once after it, should the end have passed in between.
 */
export async function usePending(deps: Deps, scope: TenantScope, entry: NonNullable<FoundPending['entry']>, accepted: boolean): Promise<Use> {
  if (entry.pending.state !== 'pending') return 'taken';
  if (accepted && isExpired(deps, entry.pending)) return 'expired';
  const used: PendingAction = { ...entry.pending, state: 'used', accepted };
  try {
    await deps.storage.kv.set(scope, PENDING, used.tokenHash.value, used as unknown as JsonObject, { ifVersion: entry.version, ttlMs: deps.limits.pendingGraceMs });
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return 'taken';
    throw error;
  }
  return accepted && isExpired(deps, entry.pending) ? 'expired' : 'used';
}

export const isExpired = (deps: Deps, pending: PendingAction): boolean => !(deps.clock.now() < Date.parse(pending.expiresAt));

/** How long a confirmation may be answered under a decision's terms. */
export function windowOf(deps: Deps, askedMs: number | undefined): number {
  const asked = typeof askedMs === 'number' && Number.isFinite(askedMs) ? askedMs : deps.limits.confirmationMs;
  return Math.min(Math.max(asked, 30_000), deps.limits.maxConfirmationMs);
}

export const expiryOf = (deps: Deps, askedMs: number | undefined): string => iso(deps.clock.now() + windowOf(deps, askedMs));

/** The action as it is now must be the one the customer was asked about. */
export function sameAction(pending: PendingAction, action: ActionDef | undefined): action is ActionDef {
  return action !== undefined && action.id === pending.action.id && action.version === pending.action.version;
}
