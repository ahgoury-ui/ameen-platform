/**
 * Where a ledger lives. A tenant's ledger is one event stream under that tenant's scope. The
 * platform's ledger (events that have no tenant) needs an event log that takes the platform scope,
 * which the composition root supplies; without one, platform records are refused.
 */
import {
  ErrorCodes,
  PlatformError,
  PlatformScope,
  assertPlatformScope,
  tenantIdOf,
  type Digest,
  type JsonObject,
  type NewEvent,
  type StoragePort,
  type StoredEvent,
  type StreamBounds,
  type TenantScope,
} from '@ameen/kernel';
import type { ChainLog, Target, Witness } from './chain.js';
import { PLATFORM_LEDGER, ledgerOfTenant } from './format.js';

/** The stream that holds a ledger, in a tenant's storage and in the platform's. */
export const LEDGER_STREAM = 'trust.ledger';
/** Key-value namespace of what trust keeps beside the stream: the last checkpoint and the schedule. */
export const STATE_NAMESPACE = 'trust.state';
const WITNESS_KEY = 'ledger.checkpoint';

/** An event log for the platform's own records. The same promises as the kernel's `EventLog`, under the platform scope. */
export interface PlatformEventLog {
  append(scope: PlatformScope, stream: string, events: readonly NewEvent[], options?: { readonly expectedSequence?: number }): Promise<number>;
  read(scope: PlatformScope, stream: string, options?: { readonly afterSequence?: number; readonly limit?: number }): Promise<readonly StoredEvent[]>;
  bounds(scope: PlatformScope, stream: string): Promise<StreamBounds>;
  trim(scope: PlatformScope, stream: string, beforeSequence: number): Promise<number>;
}

/** A tenant's scope, or the platform's for the ledger that has no tenant. */
export type LedgerScope = TenantScope | PlatformScope;

function readWitness(value: unknown): Witness | undefined {
  const witness = value as { sequence?: unknown; hash?: Digest } | null | undefined;
  return typeof witness?.sequence === 'number' && witness.hash ? { sequence: witness.sequence, hash: witness.hash } : undefined;
}

export function tenantTarget(storage: StoragePort, scope: TenantScope): Target {
  // Refuses anything that is not a real scope of the running flow, before any storage call is made.
  const ledger = ledgerOfTenant(tenantIdOf(scope));
  const { events, kv } = storage;
  const log: ChainLog = {
    append: (records, expectedSequence) => events.append(scope, LEDGER_STREAM, records, { expectedSequence }),
    read: (afterSequence, limit) => events.read(scope, LEDGER_STREAM, { afterSequence, limit }),
    bounds: () => events.bounds(scope, LEDGER_STREAM),
    trim: (beforeSequence) => events.trim(scope, LEDGER_STREAM, beforeSequence),
    readWitness: async () => readWitness((await kv.get(scope, STATE_NAMESPACE, WITNESS_KEY))?.value),
    writeWitness: async (witness) => {
      await kv.set(scope, STATE_NAMESPACE, WITNESS_KEY, witness as unknown as JsonObject);
    },
  };
  return { ledger, log };
}

export function platformTarget(platformLog: PlatformEventLog | undefined, scope: PlatformScope): Target {
  assertPlatformScope(scope);
  if (!platformLog) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'no platform event log is configured, so platform records cannot be kept');
  const log: ChainLog = {
    append: (records, expectedSequence) => platformLog.append(scope, LEDGER_STREAM, records, { expectedSequence }),
    read: (afterSequence, limit) => platformLog.read(scope, LEDGER_STREAM, { afterSequence, limit }),
    bounds: () => platformLog.bounds(scope, LEDGER_STREAM),
    trim: (beforeSequence) => platformLog.trim(scope, LEDGER_STREAM, beforeSequence),
    // The platform has no key-value store of its own; its ledger has no remembered checkpoint.
    readWitness: async () => undefined,
    writeWitness: async () => undefined,
  };
  return { ledger: PLATFORM_LEDGER, log };
}

export function targetOf(storage: StoragePort, platformLog: PlatformEventLog | undefined, scope: LedgerScope): Target {
  return PlatformScope.is(scope) ? platformTarget(platformLog, scope) : tenantTarget(storage, scope);
}
