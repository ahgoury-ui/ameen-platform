/**
 * Answers kept for a while, per tenant. The key is a digest of everything that shapes the answer,
 * the anonymised call included; the value is the anonymised answer. Real values are put in after
 * the look-up, from the call at hand, so an entry holds none.
 */
import { canonicalJson, tenantIdOf, type CryptoRegistry, type JsonObject, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import { objectOf } from './common.js';
import type { ProviderReply } from './providers/types.js';

export const CACHE_NAMESPACE = 'model.cache';

export interface ResponseCache {
  keyOf(scope: TenantScope, parts: JsonObject): string;
  get(scope: TenantScope, key: string): Promise<ProviderReply | undefined>;
  set(scope: TenantScope, key: string, reply: ProviderReply, ttlMs: number): Promise<void>;
}

export function createResponseCache(deps: { readonly kv: KeyValueStore; readonly crypto: CryptoRegistry }): ResponseCache {
  const { kv, crypto } = deps;
  return {
    keyOf: (scope, parts) => crypto.hash('sha-256', canonicalJson({ version: 1, tenant: tenantIdOf(scope), ...parts })).value,
    /** A cache that does not answer is a cache without the entry. */
    async get(scope, key) {
      const entry = await kv.get<JsonObject>(scope, CACHE_NAMESPACE, key).catch(() => undefined);
      const text = objectOf(entry?.value)['text'];
      return typeof text === 'string' ? { text, toolCalls: [], finish: 'stop', usage: { inputTokens: 0, outputTokens: 0 } } : undefined;
    },
    async set(scope, key, reply, ttlMs) {
      await kv.set(scope, CACHE_NAMESPACE, key, { text: reply.text }, { ttlMs }).catch(() => undefined);
    },
  };
}
