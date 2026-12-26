import type { JsonObject, JsonPointer, JsonSchema, JsonValue } from '../json.js';
import type { SecretRef } from '../config/secret-ref.js';
import type {
  ActionAccess,
  ActorRef,
  AutonomyLevel,
  DataClassification,
  IsoTimestamp,
  LocalizedText,
  RegionTag,
  RiskTier,
} from './common.js';

export type SlotType = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'datetime' | 'enum' | 'amount';

/** One argument of an action, described well enough to ask for it, validate it and protect it. */
export interface SlotDef {
  readonly name: string;
  readonly type: SlotType;
  readonly required: boolean;
  readonly description: string;
  /** The question to ask when the value is missing. */
  readonly prompt?: LocalizedText;
  /** For `enum`. */
  readonly values?: readonly string[];
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly classification?: DataClassification;
  /**
   * Names whose data the action touches. The action gateway sets such an argument itself, from the
   * authenticated customer of the request, and refuses a request that carries another value: it is
   * never taken from a model. An action with such a slot cannot run for an unidentified customer.
   */
  readonly bind?: 'customer.id';
}

/** How a field of a result is hidden before the result leaves the action gateway. */
export interface MaskRule {
  readonly path: JsonPointer;
  /** `drop` removes the field, `redact` replaces it, `partial` keeps the last characters, `hash` replaces it with a digest. */
  readonly strategy: 'drop' | 'redact' | 'partial' | 'hash';
  /** For `partial`: how many trailing characters stay visible. */
  readonly keepLast?: number;
}

/** When the customer must confirm: never, when policy says so, or every time. */
export type ConfirmationMode = 'never' | 'policy' | 'always';

/** What an agent may ask the platform to do. Defined by a pack or a tenant; contains no system details. */
export interface ActionDef {
  readonly id: string;
  readonly version: string;
  readonly title: LocalizedText;
  readonly description: string;
  readonly access: ActionAccess;
  readonly riskTier: RiskTier;
  /**
   * A floor: the lowest strategy level that may invoke this action. A write is typically `L3`, so a
   * turn that only plans reads cannot reach it.
   */
  readonly minStrategyLevel: AutonomyLevel;
  /**
   * A ceiling: the highest strategy level at which this action may ever run, whatever the tenant
   * and the agent allow. Below `L4` it can never run without per-action confirmation.
   */
  readonly maxAutonomy: AutonomyLevel;
  readonly slots: readonly SlotDef[];
  readonly confirmation: ConfirmationMode;
  readonly resultMasking: readonly MaskRule[];
  /** The most sensitive class of data the action reads or returns. */
  readonly dataClassification: DataClassification;
  /** Whether repeating the call with the same arguments is harmless. Only such reads are retried. */
  readonly idempotent: boolean;
  /** What the result looks like after the binding's mapping, in the words of `resultSchemaProblem`. A result that is not that is not returned. */
  readonly resultSchema?: JsonSchema;
  readonly timeoutMs?: number;
}

/** How an action is carried out. `connector`: a tenant system; `pack`: a pack hook; `fixture`: demonstration data. */
export type ExecutorKind = 'connector' | 'pack' | 'fixture' | 'mcp';

/** Where a binding comes from, in resolution order. A `fixture` binding is usable only by a `demo` tenant. */
export type BindingSource = 'tenant' | 'pack' | 'fixture';

export interface ExecutorTarget {
  readonly kind: ExecutorKind;
  /** The connector, hook, fixture or tool server, by id. Never a URL with credentials. */
  readonly ref: string;
  /** The operation on that target: an endpoint id, a named query, a tool name. */
  readonly operation?: string;
  readonly region?: RegionTag;
}

/** One assignment in a mapping: exactly one of `from`, `template` or `value` supplies what goes to `to`. */
export interface MappingRule {
  readonly to: JsonPointer;
  readonly from?: JsonPointer;
  /** Text with `{{/pointer}}` placeholders. */
  readonly template?: string;
  readonly value?: JsonValue;
  /** With `from`, which then names a list: a list is written whose items are built from the items there by these rules. Their pointers start at the item. */
  readonly each?: readonly MappingRule[];
}

export type ApprovalState = 'draft' | 'pending' | 'approved' | 'rejected' | 'revoked';

export interface BindingApproval {
  readonly state: ApprovalState;
  readonly requestedBy?: ActorRef;
  readonly decidedBy?: ActorRef;
  readonly decidedAt?: IsoTimestamp;
  /** The change request on the ledger that carried the decision. */
  readonly changeId?: string;
}

/** Connects an action to the system that performs it for one tenant. A write runs only when `approval.state` is `approved`. */
export interface ActionBinding {
  readonly actionId: string;
  readonly version: string;
  readonly source: BindingSource;
  readonly target: ExecutorTarget;
  readonly argumentMapping: readonly MappingRule[];
  readonly resultMapping: readonly MappingRule[];
  readonly approval: BindingApproval;
  /** Credentials by reference only, keyed by the name the executor expects. */
  readonly secrets: Readonly<Record<string, SecretRef>>;
  readonly settings?: JsonObject;
}
