/** What the life of a model is wired with, by the composition root. */
import type { ActionDef, ActorRef, AuditLedgerPort, Clock, CryptoRegistry, IdGenerator, PlatformScope, StoragePort, Tenant, TenantScope } from '@ameen/kernel';
import type { RolloutSettings } from '@ameen/model-gateway';
import type { LedgerSigner } from '@ameen/trust';
import type { PackIdentity, PackOutcome } from '../gate.js';
import type { ModelIdentity } from './types.js';

export interface ModelLifecycleOptions {
  readonly storage: Pick<StoragePort, 'documents' | 'kv'>;
  /** Where the platform keeps what belongs to no tenant. No tenant has this scope. */
  readonly scope: TenantScope;
  readonly ledger: Pick<AuditLedgerPort, 'appendPlatform'> & { read(scope: PlatformScope, options: { readonly afterSequence: number; readonly limit: number }): Promise<{ readonly records: readonly { readonly sequence: number; readonly body: object }[] }> };
  readonly signer: LedgerSigner;
  readonly crypto: CryptoRegistry;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** The chat routes of this node as they are configured now, in their order. */
  readonly routes: readonly ModelIdentity[];
  readonly settings: RolloutSettings;
  /** Digest of what the engine tells every model and of its version. */
  readonly engine: string;
  /** Every pack this node has loaded. */
  readonly packs: readonly PackIdentity[];
  /** Of those, the ones that serve a tenant. */
  readonly packsOf: (tenant: Tenant) => readonly PackIdentity[];
  /** An action as the tenant's packs were signed with it, without anything the tenant changed. `undefined`: none of them has it. */
  readonly signedAction: (tenant: Tenant, id: string) => Promise<ActionDef | undefined>;
  /** The tenants of the deployment that are served. */
  readonly tenants: () => Promise<readonly Tenant[]>;
  /**
   * What a start without an inventory does. `adopt`: takes the configured routes over as they are.
   * `empty`: begins with no model in service. `refuse`: nothing, because a store without one may be
   * an old copy, in which a model that was taken back would serve again.
   */
  readonly firstStart: 'adopt' | 'empty' | 'refuse';
  /**
   * Told when a model was taken back, and when something could not be written down. `standing`: a
   * trial is in the same stage for a week. `resting`: a trial reaches nobody, because its offline
   * report does not hold here. Never throws.
   */
  readonly onEvent?: (event: { readonly type: 'rolled_back' | 'failed' | 'not_in_service' | 'standing' | 'resting'; readonly route?: string; readonly error?: unknown }) => void;
}

/** Runs the sets of every pack with one route alone. `now` is what the model in service made of them. */
export type Examine = (route: string, now: readonly PackOutcome[]) => Promise<readonly PackOutcome[]>;

export interface Step {
  readonly by: ActorRef;
  readonly reason: string;
}

export const REASON_CHARS = 200;
