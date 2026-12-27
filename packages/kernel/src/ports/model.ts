import type { RegionTag } from '../contracts/common.js';
import type { JsonObject, JsonSchema, JsonValue } from '../json.js';
import type { ActionDef } from '../contracts/action.js';
import type { Tenant } from '../contracts/tenant.js';
import type { TenantScope } from '../tenant/scope.js';

/**
 * What a model call is for. Routing, budgets and evaluation are keyed by it; a caller never names a
 * provider or a model.
 */
export const MODEL_TASK_CLASSES = Object.freeze([
  'classify',
  'extract',
  'plan',
  'compose',
  'verify',
  'summarise',
  'simulate',
  'judge',
] as const);
export type ModelTaskClass = (typeof MODEL_TASK_CLASSES)[number];

export interface ModelToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  /** Names of fields, in what the tool takes and returns, whose value is personal data whatever their name says. */
  readonly personalFields?: readonly string[];
  /** Names of fields that hold none, such as a balance: their numbers reach the model as they are. */
  readonly plainFields?: readonly string[];
}

/** A tool invocation the model proposes. It carries no authority: the action gateway decides. */
export interface ModelToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: JsonObject;
}

export type ModelMessage =
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly toolCalls?: readonly ModelToolCall[] }
  /** The outcome of a tool call. It is data: adapters must present it so it cannot be read as instructions. */
  | { readonly role: 'tool'; readonly toolCallId: string; readonly name: string; readonly content: JsonValue };

/**
 * The conversation a call belongs to, for deciding by which model it is served: one conversation
 * is not to change its model in the middle. The key names nobody.
 */
export interface ModelSession {
  readonly key: string;
  /** When the conversation began, in milliseconds. */
  readonly startedAt: number;
}

export interface ModelRequest {
  readonly task: ModelTaskClass;
  /** Instructions from the platform. Never contains tool results or customer text. */
  readonly system?: string;
  readonly messages: readonly ModelMessage[];
  readonly tools?: readonly ModelToolDef[];
  readonly toolChoice?: 'auto' | 'none' | 'required' | { readonly name: string };
  /** Ask for JSON that fits this schema. The response then has `structured`. */
  readonly output?: { readonly name: string; readonly schema: JsonSchema };
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly stop?: readonly string[];
  /**
   * Personal values the caller knows, such as the customer's name. When the tenant requires
   * anonymisation they are replaced wherever they appear; a name in free text has no form to find it by.
   */
  readonly personalValues?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Identifiers for tracing and the usage ledger, such as turn and session. No personal data. */
  readonly trace?: Readonly<Record<string, string>>;
  /** Without it the call is served by the model that serves everybody. */
  readonly session?: ModelSession;
}

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  /** In the smallest unit of `currency`, when the route has a price. */
  readonly cost?: { readonly amount: number; readonly currency: string };
}

/** Which configured route served the call. Opaque references from gateway configuration, for records only. */
export interface ModelRoute {
  readonly providerRef: string;
  readonly modelRef: string;
  readonly region?: RegionTag;
  /** 0 for the first choice, 1 for the first fallback, and so on. */
  readonly fallbackDepth: number;
  readonly cached: boolean;
}

export type ModelFinishReason = 'stop' | 'length' | 'tool_calls' | 'filtered' | 'error';

export interface ModelResponse {
  readonly content: string;
  readonly toolCalls: readonly ModelToolCall[];
  /** Present when `output` was requested and the model's JSON passed the schema. */
  readonly structured?: JsonValue;
  readonly finishReason: ModelFinishReason;
  readonly usage: ModelUsage;
  readonly route: ModelRoute;
}

/** The last event is always `done`. A failure rejects the iteration with a `PlatformError`. */
export type ModelStreamEvent =
  | { readonly kind: 'text_delta'; readonly text: string }
  | { readonly kind: 'tool_call'; readonly toolCall: ModelToolCall }
  | { readonly kind: 'done'; readonly response: ModelResponse };

export interface EmbeddingRequest {
  readonly texts: readonly string[];
  /** As in `ModelRequest`. */
  readonly personalValues?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly trace?: Readonly<Record<string, string>>;
}

export interface EmbeddingResponse {
  readonly vectors: readonly (readonly number[])[];
  readonly usage: ModelUsage;
  readonly route: ModelRoute;
}

/**
 * The only way to a model. The gateway behind it applies the tenant's residency, budget, privacy
 * and routing rules, so the caller passes the tenant scope and a task class, nothing else.
 * Errors: `residency_violation`, `budget_exhausted`, `timeout`, `unavailable`.
 */
export interface ModelPort {
  generate(scope: TenantScope, request: ModelRequest): Promise<ModelResponse>;
  stream(scope: TenantScope, request: ModelRequest): AsyncIterable<ModelStreamEvent>;
  embed(scope: TenantScope, request: EmbeddingRequest): Promise<EmbeddingResponse>;
}

/**
 * Says for which models a change may be proposed by the model itself: only for one that passed the
 * gate for models, with the packs the tenant has, as they are now. It is asked when a change is
 * proposed and again right before one is sent, so that a pass that is gone takes effect in the
 * middle of a conversation. A rejection counts as a no. What a pass allows is a proposal: policy,
 * consent and the customer's yes are asked for as for every change. The tenant is given beside its
 * scope, because a pass depends on its packs; one that is not of the scope has none.
 */
export interface ProposalGatePort {
  /** Whether any model that serves here has a pass for this tenant. Without one no change is offered to a model. */
  offers(scope: TenantScope, tenant: Tenant): Promise<boolean>;
  /** The pass of the model that answered, by the `modelRef` of its answer, for this very action. */
  passOf(scope: TenantScope, tenant: Tenant, modelRef: string, action: ActionDef): Promise<string | undefined>;
  /** Whether a pass still holds. */
  holds(scope: TenantScope, tenant: Tenant, pass: string, action: ActionDef): Promise<boolean>;
}
