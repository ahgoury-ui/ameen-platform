/**
 * Actions that wait for a second person. The token of such an action went to the conversation, not
 * to staff; staff see the action itself and answer it here, through the same checks as every other
 * answer (./confirm.ts). Needs `actions.confirm`, and nobody the request counts as may answer.
 */
import { ErrorCodes, tenantIdOf, type ActionOutcome, type ActorRef, type JsonObject, type PageOptions, type Principal, type ReceiptAction, type TenantScope } from '@ameen/kernel';
import { fail, isRecord } from './common.js';
import { answerPending } from './confirm.js';
import { PENDING, findByDigest, isExpired, type PendingAction } from './confirmation.js';
import type { Parts } from './execute.js';
import { nameFor } from './receipts.js';
import type { Deps } from './types.js';

export interface HeldAction {
  readonly id: string;
  readonly action: ReceiptAction;
  readonly args: JsonObject;
  readonly actor: ActorRef;
  readonly customerId?: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface HeldActions {
  /** Those that can still be answered. A page may hold fewer than the limit. Who may see them is decided by whoever calls this. */
  list(scope: TenantScope, options?: PageOptions): Promise<{ readonly items: readonly HeldAction[]; readonly cursor?: string }>;
  answer(scope: TenantScope, id: string, input: { readonly principal: Principal; readonly accepted: boolean }): Promise<ActionOutcome>;
}

const viewOf = (deps: Deps, scope: TenantScope, id: string, { action, args, actor, customerId, sessionId, createdAt, expiresAt }: PendingAction): HeldAction => ({ id, action, args, actor, sessionId: nameFor(deps, tenantIdOf(scope), sessionId), createdAt, expiresAt, ...(customerId === undefined ? {} : { customerId }) });

export function createHeld(deps: Deps, parts: Parts): HeldActions {
  return Object.freeze({
    async list(scope, options = {}) {
      const page = await deps.storage.kv.list(scope, PENDING, options);
      const items = page.items.flatMap(({ key, value }) => {
        const pending = value as unknown as PendingAction;
        return isRecord(pending) && pending.method === 'dual_control' && pending.state === 'pending' && !isExpired(deps, pending) ? [viewOf(deps, scope, key, pending)] : [];
      });
      return { items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    async answer(scope, id, { principal, accepted }) {
      const found = await findByDigest(deps, scope, tenantIdOf(scope), id);
      if (found.entry?.pending.method !== 'dual_control') throw fail(ErrorCodes.NOT_FOUND, 'action_not_held');
      const { pending } = found.entry;
      return answerPending(deps, parts, scope, { token: '', accepted, actor: { kind: principal.kind, id: principal.id }, principal, sessionId: pending.sessionId, turnId: `staff:${deps.ids.next('ans')}`, customer: { authLevel: 'anonymous' } }, found);
    },
  } satisfies HeldActions);
}
