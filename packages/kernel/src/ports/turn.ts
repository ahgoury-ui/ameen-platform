import type { TurnEvent, TurnRequest, TurnResponse } from '../contracts/turn.js';
import type { TenantScope } from '../tenant/scope.js';

/**
 * Runs a conversation turn. Channels call it to serve customers; evaluations call it to drive the
 * same engine. A confirmation is a turn whose input has `kind: 'confirmation'`.
 * `tenant_scope_violation` when the request names a tenant other than the scope's.
 */
export interface TurnRunnerPort {
  run(scope: TenantScope, request: TurnRequest): Promise<TurnResponse>;
  stream(scope: TenantScope, request: TurnRequest): AsyncIterable<TurnEvent>;
}
