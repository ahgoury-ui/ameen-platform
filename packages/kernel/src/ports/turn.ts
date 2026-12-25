import type { TurnEvent, TurnRequest, TurnResponse, TurnTrace } from '../contracts/turn.js';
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

/**
 * How a finished turn was handled: its routes, its strategy and whether a model took part. For
 * evaluations and operations. `undefined` when the session has no such turn, or it has not ended.
 */
export interface TurnTracePort {
  trace(scope: TenantScope, sessionId: string, turnId: string): Promise<TurnTrace | undefined>;
}
