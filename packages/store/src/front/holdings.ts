import { tenantIdOf, type HoldingKind, type Holdings } from '@ameen/kernel';
import { encodeCursor, invalid, keyRange, pageLimit, toPage } from './checks.js';
import type { FrontParts } from './records.js';
import { decodeText } from './text.js';

const KINDS: readonly string[] = ['kv', 'documents', 'events', 'jobs', 'vectors'] satisfies readonly HoldingKind[];

/** The names of what a tenant holds: decision 0056. */
export function holdingFront({ backend: { holdings } }: FrontParts): Holdings {
  return {
    async list(scope, kind, options = {}) {
      const tenantId = tenantIdOf(scope);
      if (!KINDS.includes(kind)) throw invalid(`the kind must be one of ${KINDS.join(', ')}`);
      const names = await holdings.names(tenantId, kind, keyRange(`holdings:${kind}`, options));
      return toPage(names, pageLimit(options), (name) => encodeCursor(`holdings:${kind}`, [name]), decodeText);
    },
  };
}
