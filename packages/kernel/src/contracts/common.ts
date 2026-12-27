import { ErrorCodes, PlatformError } from '../errors.js';

/** RFC 3339 timestamp in UTC, such as `2026-12-23T10:15:00.000Z`. */
export type IsoTimestamp = string;

/** BCP 47 language tag, such as `en` or `ar-AE`. */
export type Locale = string;

/** Text per locale. */
export type LocalizedText = Readonly<Record<Locale, string>>;

/**
 * Where data is stored or processed. Tags are free-form names chosen by the deployment and matched
 * exactly; the kernel gives them no meaning beyond equality.
 */
export type RegionTag = string;

const REGION_TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function parseRegionTag(value: string): RegionTag {
  if (typeof value !== 'string' || !REGION_TAG_PATTERN.test(value)) {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'region tag must be 1 to 63 lowercase letters, digits or hyphens');
  }
  return value;
}

/** Where a tenant's data may be stored and processed. */
export interface ResidencyPolicy {
  /** `false`: no restriction (for example a demonstration tenant). `true`: only `home` and `allowed`. */
  readonly restrict: boolean;
  readonly home: RegionTag;
  readonly allowed: readonly RegionTag[];
}

/**
 * Whether a target in `region` may receive this tenant's data. With a restricting policy, a target
 * with no region tag is refused: an unknown location is not a permitted one.
 */
export function isRegionAllowed(policy: ResidencyPolicy, region: RegionTag | undefined): boolean {
  if (!policy.restrict) return true;
  if (region === undefined) return false;
  return region === policy.home || policy.allowed.includes(region);
}

/**
 * How sensitive a piece of data is. Packs and tenants define further classes with their own
 * masking and retention; the kernel names only the generic ones.
 */
export type DataClassification = string;

export const BASE_DATA_CLASSIFICATIONS = Object.freeze(['public', 'internal', 'personal', 'sensitive', 'secret'] as const);
export type BaseDataClassification = (typeof BASE_DATA_CLASSIFICATIONS)[number];

/** The strategy levels of section 4 of the architecture, least autonomous first. */
export const AUTONOMY_LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4'] as const);
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export function autonomyRank(level: AutonomyLevel): number {
  const rank = AUTONOMY_LEVELS.indexOf(level);
  if (rank < 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'unknown autonomy level');
  return rank;
}

/** Whether `required` is at or below `ceiling`. */
export function autonomyAllows(ceiling: AutonomyLevel, required: AutonomyLevel): boolean {
  return autonomyRank(required) <= autonomyRank(ceiling);
}

/** The ceiling that results from several ceilings: the lowest of them. Only for ceilings, never for a minimum. */
export function autonomyCeiling(first: AutonomyLevel, ...rest: AutonomyLevel[]): AutonomyLevel {
  return rest.reduce((lowest, level) => (autonomyRank(level) < autonomyRank(lowest) ? level : lowest), first);
}

export const RISK_TIERS = Object.freeze(['low', 'medium', 'high', 'critical'] as const);
export type RiskTier = (typeof RISK_TIERS)[number];

export type ActionAccess = 'read' | 'write';

/** How strongly the person on the channel has been identified. */
export const AUTH_LEVELS = Object.freeze(['anonymous', 'identified', 'authenticated', 'step_up'] as const);
export type AuthLevel = (typeof AUTH_LEVELS)[number];

export type ActorKind = 'customer' | 'staff' | 'agent' | 'external_agent' | 'service' | 'system';

/** Who did something. Recorded in receipts and audit entries. */
export interface ActorRef {
  readonly kind: ActorKind;
  readonly id: string;
  /** Set when the actor works for someone else, such as an agent acting for a customer. */
  readonly onBehalfOf?: { readonly kind: ActorKind; readonly id: string };
}

/** The customer a turn is for. `id` is absent until the customer is identified. */
export interface CustomerRef {
  readonly id?: string;
  readonly authLevel: AuthLevel;
}

/** The channel a turn arrived on. `kind` names a registered channel adapter. */
export interface ChannelRef {
  readonly kind: string;
  /** The channel's own conversation or endpoint identifier, when it has one. */
  readonly address?: string;
}

/** Where a statement in an answer comes from. */
/** Where in a document something stands, as somebody who opens the file finds it. */
export interface DocumentPlace {
  readonly kind: 'page' | 'sheet' | 'slide';
  /** Counted from 1 in the order of the file, whatever number is printed on it. */
  readonly number: number;
  /** The last page, where it goes over more than one. */
  readonly to?: number;
  /** What a sheet is called. */
  readonly name?: string;
}

export interface Citation {
  readonly id: string;
  readonly kind: 'knowledge' | 'action_result' | 'approved_answer';
  /** Knowledge source id, or the receipt id of the action result. */
  readonly sourceId: string;
  readonly title?: string;
  readonly uri?: string;
  readonly snippet?: string;
  readonly retrievedAt?: IsoTimestamp;
  /** For a passage of a document that has pages, sheets or slides. */
  readonly place?: DocumentPlace;
  /** The passage was read from a picture or a scanned page: how certain the least certain word or figure in it is, 0 to 100. */
  readonly pictureCertainty?: number;
}
