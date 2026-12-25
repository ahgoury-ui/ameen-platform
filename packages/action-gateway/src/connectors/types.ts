/** What the connector executor asks of an adapter beyond the kernel's `ConnectorAdapter`. */
import type { ConnectorAdapter, ConnectorCall, ConnectorDef, ConnectorResult, TenantScope } from '@ameen/kernel';

/** A call that is ready to go: destination checked and pinned, credentials at hand, nothing sent. */
export interface PreparedCall {
  send(signal: AbortSignal | undefined): Promise<ConnectorResult>;
}

/**
 * An adapter that can refuse before it sends. The executor uses `prepare` where an adapter has it,
 * so that a destination that is not permitted or a missing credential is a refusal at the binding
 * stage, and falls back to `invoke` for an adapter that has only the kernel's contract.
 */
export interface PreparingConnectorAdapter extends ConnectorAdapter {
  prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall>;
}

export function canPrepare(adapter: ConnectorAdapter): adapter is PreparingConnectorAdapter {
  return typeof (adapter as Partial<PreparingConnectorAdapter>).prepare === 'function';
}
