/** Connectors that whoever starts the server adds to those that are built in. Guide: docs/guides/write-a-connector.md. */
import type { Outbound } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, type Clock, type ConnectorAdapter, type SecretsPort } from '@ameen/kernel';

/** What a connector is given. There is no other way to a secret of a tenant, and none to a system that the operator's settings do not permit. */
export interface ConnectorParts {
  readonly outbound: Pick<Outbound, 'check' | 'checkHost' | 'send'>;
  readonly secrets: SecretsPort;
  readonly clock: Clock;
}
export type OwnConnectors = (parts: ConnectorParts) => readonly ConnectorAdapter[];

/** Kinds that are the platform's: what two people approved as one of them is not carried out by anything else. */
const TAKEN: ReadonlySet<string> = new Set(['rest', 'mcp', 'postgres', 'sqlserver', 'csv', 'excel']);

export function ownConnectors(make: OwnConnectors | undefined, { outbound, secrets, clock }: ConnectorParts): readonly ConnectorAdapter[] {
  const made = make?.({
    outbound, clock,
    secrets: Object.freeze({ resolve: (scope, ref) => secrets.resolve(scope, ref) } satisfies SecretsPort),
  }) ?? [];
  const seen = new Set<string>();
  for (const { kind } of made) {
    if (TAKEN.has(kind) || seen.has(kind)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `connectors: the kind ${kind} is there already`);
    seen.add(kind);
  }
  return made;
}
