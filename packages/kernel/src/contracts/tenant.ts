import type { TenantId } from '../tenant/scope.js';
import type { AutonomyLevel, IsoTimestamp, Locale, ResidencyPolicy } from './common.js';

/** `demo`: may use fixture data. `live`: never falls back to fixtures. */
export type TenantMode = 'demo' | 'live';

export type TenantStatus = 'provisioning' | 'active' | 'suspended' | 'deleted';

export interface TenantPrivacy {
  /** Personal data is replaced with placeholders before any model call. */
  readonly anonymiseModelInput: boolean;
}

/**
 * One organisation served by the platform. Settings owned by other modules (keys, roles, bindings,
 * policies, budgets) are stored by those modules under the tenant's scope, not here.
 */
export interface Tenant {
  readonly id: TenantId;
  readonly displayName: string;
  readonly mode: TenantMode;
  readonly status: TenantStatus;
  readonly residency: ResidencyPolicy;
  /** The highest strategy level any agent of this tenant may use. */
  readonly autonomyCeiling: AutonomyLevel;
  readonly defaultLocale: Locale;
  readonly locales: readonly Locale[];
  /** The packs this tenant has installed, by pack id. */
  readonly packIds: readonly string[];
  readonly privacy: TenantPrivacy;
  /** Set for a tenant that somebody made for themselves to try the platform: it is refused much, and erased when it ends. Nobody puts it into a record or takes it out. Decision 0128. */
  readonly trial?: { readonly endsAt: IsoTimestamp };
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}
