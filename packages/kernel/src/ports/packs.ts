import type { ActionBinding, ActionDef } from '../contracts/action.js';
import type { JsonValue } from '../json.js';
import type { TenantScope } from '../tenant/scope.js';

export interface PackSummary {
  readonly id: string;
  readonly version: string;
  /** Whether the manifest signature was verified when the pack was loaded. An unverified pack is never served. */
  readonly verified: true;
}

/** One named part of the tenant's effective pack content, after overlays. */
export interface PackSection<T extends JsonValue = JsonValue> {
  readonly name: string;
  /** Changes whenever the content does; recorded with decisions that used it. */
  readonly version: string;
  readonly content: T;
}

/**
 * Read access to what a tenant's packs and overlays define. Actions and default bindings are
 * typed; everything else (agents, routing, rules, disclosures, retention, workflows, UI
 * components, data classes) is a named section whose format belongs to the packs module.
 */
export interface PackRegistryPort {
  packs(scope: TenantScope): Promise<readonly PackSummary[]>;
  actions(scope: TenantScope): Promise<readonly ActionDef[]>;
  action(scope: TenantScope, actionId: string): Promise<ActionDef | undefined>;
  /** The pack's own binding for an action: a pack hook, or a fixture for demonstration tenants. */
  defaultBinding(scope: TenantScope, actionId: string): Promise<ActionBinding | undefined>;
  section<T extends JsonValue = JsonValue>(scope: TenantScope, name: string): Promise<PackSection<T> | undefined>;
}
