/**
 * What the limits remember of a customer: when they asked for what a limit counts, and the amount.
 * It is given out and not erased: a limit that somebody could clear by asking for an erasure would
 * be none. It goes by itself when the period of the limit is over.
 */
import type { CryptoRegistry, DataSubjectSource, JsonObject, KeyValueStore } from '@ameen/kernel';
import { VELOCITY_NAMESPACE, velocitySubject } from './limits.js';

export function limitsSource(deps: { readonly kv: Pick<KeyValueStore, 'list'>; readonly crypto: Pick<CryptoRegistry, 'hash'> }): DataSubjectSource {
  return {
    name: 'limits',
    retainedBecause: 'what a limit has counted is kept until the period of the limit is over; else an erasure would clear the limit',
    async collect(scope, subjectId) {
      const own = `.${velocitySubject(deps.crypto, 'customer', subjectId)}`;
      const found: JsonObject[] = [];
      let cursor: string | undefined;
      // Kept by limit, and a limit that is no longer in force may still have counted: so all are looked through.
      do {
        const page = await deps.kv.list(scope, VELOCITY_NAMESPACE, { limit: 500, ...(cursor === undefined ? {} : { cursor }) });
        for (const { key, value } of page.items) {
          if (!key.endsWith(own)) continue;
          const entries = ((value as JsonObject)['entries'] ?? []) as JsonObject[];
          found.push({ limit: key.slice(0, -own.length), counted: entries.map(({ at, amount, currency }) => ({ at: new Date(Number(at)).toISOString(), ...(amount === undefined ? {} : { amount }), ...(currency === undefined ? {} : { currency }) })) as JsonObject[] });
        }
        cursor = page.cursor;
      } while (cursor !== undefined);
      return found;
    },
  };
}
