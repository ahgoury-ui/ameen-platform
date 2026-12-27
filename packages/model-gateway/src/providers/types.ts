/**
 * What a provider family is to the gateway: a pure mapping between the platform's call and that
 * family's HTTP bodies. Sending, credentials, retries, privacy and budgets are not its business.
 */
import type { JsonObject, JsonSchema, ModelMessage, ModelRequest, ModelToolDef } from '@ameen/kernel';

/** A call as it leaves the gateway: already anonymised, with names and ids every family accepts. */
export interface ProviderCall {
  readonly system?: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ModelToolDef[];
  readonly toolChoice?: NonNullable<ModelRequest['toolChoice']>;
  readonly output?: { readonly name: string; readonly schema: JsonSchema };
  readonly temperature?: number;
  readonly stop?: readonly string[];
}

export const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'] as const;
export type MaxTokensField = (typeof MAX_TOKENS_FIELDS)[number];
export const EFFORT_FIELDS = ['reasoning_effort', 'reasoning.effort'] as const;
export type EffortField = (typeof EFFORT_FIELDS)[number];

/** A call for one route. */
export interface RoutedCall extends ProviderCall {
  readonly model: string;
  readonly maxOutputTokens: number;
  /** `strict`: the provider enforces the schema. `json`: it only promises JSON, and the schema is in the instructions. */
  readonly schemaMode: 'strict' | 'json';
  /** How much the model is to think before it answers, in the provider's own word. */
  readonly effort?: string;
  /** Chat-completions format: where that word goes. */
  readonly effortField?: EffortField;
  /** Chat-completions format: for a model that takes only one of the two, whatever its provider's others take. */
  readonly maxTokensField?: MaxTokensField;
}

export interface ProviderToolCall {
  /** JSON text as the provider sent it, or the parsed object where the family sends one. */
  readonly arguments: unknown;
  readonly name: string;
}

export interface ProviderUsage {
  /** Every token the provider read, cached ones included. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
}

export interface ProviderReply {
  readonly text: string;
  readonly toolCalls: readonly ProviderToolCall[];
  readonly finish: 'stop' | 'length' | 'tool_calls' | 'filtered';
  readonly usage?: ProviderUsage;
  readonly usageMalformed?: true;
}

export interface HttpCall {
  /** Added to the provider's configured endpoint. */
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: JsonObject;
}

/** Reads one streamed answer. */
export interface StreamReader {
  /** Takes one event and returns the text it adds. */
  event(name: string, data: string): string;
  /** The last event has been seen; what the connection still holds does not matter. */
  readonly done: boolean;
  /** The whole answer. Throws when the stream ended before the provider said that it was finished. */
  finish(): ProviderReply;
}

export interface EmbeddingReply {
  readonly vectors: readonly (readonly number[])[];
  readonly usage?: ProviderUsage;
  readonly usageMalformed?: true;
}

export interface ProviderMapping {
  credentialHeader(secret: string): readonly [name: string, value: string];
  chat(call: RoutedCall, streaming: boolean): HttpCall;
  readChat(body: unknown): ProviderReply;
  streamReader(): StreamReader;
  embeddings?(model: string, texts: readonly string[]): HttpCall;
  readEmbeddings?(body: unknown): EmbeddingReply;
  /** Whether an error answer is the provider's content filter declining the request. */
  isFiltered?(body: unknown): boolean;
}
