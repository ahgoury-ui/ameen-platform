/** What the connector executor asks of an adapter beyond the kernel's `ConnectorAdapter`. */
import type { ConnectorAdapter, ConnectorCall, ConnectorDef, ConnectorResult, TenantScope } from '@ameen/kernel';

/** A call that is ready to go: destination checked and pinned, credentials at hand, nothing sent. */
export interface PreparedCall {
  send(signal: AbortSignal | undefined): Promise<ConnectorResult>;
  /** Gives back what was opened for the call, where the call does not take place. */
  release?(): Promise<void>;
}

/**
 * An adapter that can refuse before it sends. The executor uses `prepare` where an adapter has it,
 * so that a destination that is not permitted or a missing credential is a refusal at the binding
 * stage, and falls back to `invoke` for an adapter that has only the kernel's contract.
 */
export interface PreparingConnectorAdapter extends ConnectorAdapter {
  readonly carriesDelegated?: true;
  /** Its `prepare` talks to the system, so a system that is silent there counts as one that is down. */
  readonly reachesOut?: true;
  prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall>;
}

/**
 * Says that the adapter sends the credential in `call.delegated` and nothing in its place. The
 * executor gives a call that must run as the caller only to an adapter that says so; every other
 * adapter, present or future, refuses such a call without having to know about it.
 */
export interface DelegatingConnectorAdapter extends ConnectorAdapter {
  readonly carriesDelegated: true;
}

export function carriesDelegated(adapter: ConnectorAdapter): adapter is DelegatingConnectorAdapter {
  return (adapter as Partial<DelegatingConnectorAdapter>).carriesDelegated === true;
}

export function canPrepare(adapter: ConnectorAdapter): adapter is PreparingConnectorAdapter {
  return typeof (adapter as Partial<PreparingConnectorAdapter>).prepare === 'function';
}
