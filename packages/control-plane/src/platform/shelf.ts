/**
 * Bundles of tenants that are not there, kept under the platform's own id while a request to
 * restore one is open. A bundle holds the whole configuration of a tenant, names of its staff
 * included, so it goes as soon as nothing waits for it, and with the tenant when that is erased.
 */
import { ErrorCodes, PlatformError, canonicalJson, isoTimestamp, platformScope, type JsonObject, type JsonValue } from '@ameen/kernel';
import { openBundle, type Bundle } from '../bundle/format.js';
import type { Bundles } from '../bundle/import.js';
import { checkParts } from '../bundle/parts.js';
import { allOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { CUT_OFF_MS, waitingChanges } from '../waiting.js';

const BUNDLES = 'control.bundles';

interface Entry {
  readonly tenantId: string;
  /** When it came to be here. A request from before that waits for one that is gone. */
  readonly since: string;
  readonly takenAt: string;
  /** The requests that were made for it since it was last taken. None: one may be on its way. */
  readonly changes: readonly string[];
  readonly bundle: JsonValue;
}

export interface BundleShelf {
  /** Opens a bundle of a tenant and keeps it. Returns its digest. */
  take(tenantId: string, value: unknown): Promise<string>;
  /** Says which request the bundle is kept for. */
  keepFor(tenantId: string, digest: string, changeId: string): Promise<void>;
  /** Removes one that was taken for a request that was then refused, unless another request names it. */
  drop(tenantId: string, digest: string): Promise<void>;
  /** `not_found` when it is not kept, or not any more. */
  load(tenantId: string, digest: string): Promise<Bundle>;
  /** Removes every bundle no request waits for any more: carried out, refused, failed or run out. Returns how many went. */
  tidy(): Promise<number>;
  /** Removes the bundles of one tenant. */
  forget(tenantId: string): Promise<void>;
}

/** Whether an open request names a bundle that is kept. Asked of the requests: one whose entry here was not marked, because the server stopped, needs its bundle too. */
async function neededBy(deps: ControlPlaneDeps, of: (tenantId: string, digest: string) => string): Promise<(id: string, since: string) => boolean> {
  const open = await waitingChanges(deps, deps.reservedScope(platformScope()));
  return (id, since) => open.some(({ createdAt, payload }) => createdAt >= since && of(String(payload['tenantId']), String(payload['bundle'])) === id);
}

export function createBundleShelf(deps: ControlPlaneDeps, bundles: Bundles): BundleShelf {
  const { storage: { documents }, reservedScope, clock } = deps;
  const scope = () => reservedScope(platformScope());
  const docId = (tenantId: string, digest: string): string => `${tenantId}.${digest.slice('sha-256:'.length)}`;
  const entries = (where?: JsonObject) => allOf((cursor) => documents.query<JsonObject>(scope(), BUNDLES, { limit: 20, ...(where === undefined ? {} : { where: where as Record<string, string> }), ...(cursor === undefined ? {} : { cursor }) }));

  return {
    async take(tenantId, value) {
      const bundle = await openBundle(deps, value, tenantId);
      checkParts(bundles.parts, bundle.content);
      const { content } = bundle.manifest;
      const found = await documents.get<JsonObject>(scope(), BUNDLES, docId(tenantId, content));
      const now = isoTimestamp(clock);
      const entry: Entry = { tenantId, since: (found?.value as unknown as Entry | undefined)?.since ?? now, takenAt: now, changes: [], bundle: JSON.parse(canonicalJson(bundle as unknown as JsonValue)) as JsonValue };
      await documents.put(scope(), BUNDLES, docId(tenantId, content), entry as unknown as JsonObject, { ifVersion: found?.version ?? 0 });
      return content;
    },
    async keepFor(tenantId, digest, changeId) {
      const found = await documents.get<JsonObject>(scope(), BUNDLES, docId(tenantId, digest));
      if (!found) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the bundle was removed meanwhile');
      const entry = found.value as unknown as Entry;
      await documents.put(scope(), BUNDLES, docId(tenantId, digest), { ...entry, changes: [...entry.changes, changeId] } as unknown as JsonObject, { ifVersion: found.version });
    },
    async drop(tenantId, digest) {
      const found = await documents.get<JsonObject>(scope(), BUNDLES, docId(tenantId, digest));
      if (!found) return;
      const { changes, since } = found.value as unknown as Entry;
      if (changes.length === 0 && !(await neededBy(deps, docId))(docId(tenantId, digest), since)) await documents.delete(scope(), BUNDLES, docId(tenantId, digest), { ifVersion: found.version });
    },
    async load(tenantId, digest) {
      const stored = await documents.get<JsonObject>(scope(), BUNDLES, docId(tenantId, digest));
      if (!stored) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such bundle');
      const bundle = await openBundle(deps, (stored.value as unknown as Entry).bundle, tenantId);
      if (bundle.manifest.content !== digest) throw invalid('this is another bundle');
      checkParts(bundles.parts, bundle.content);
      return bundle;
    },
    async tidy() {
      let gone = 0;
      // In this order: a request made after its bundle was read here has given it another version.
      const kept = await entries();
      const needed = await neededBy(deps, docId);
      for (const { id, value, version } of kept) {
        const { changes, since, takenAt } = value as unknown as Entry;
        if (clock.now() - Date.parse(takenAt) < CUT_OFF_MS && changes.length === 0) continue;
        if (needed(id, since)) continue;
        // Asked for again in this moment, it has another version and stays.
        if (await documents.delete(scope(), BUNDLES, id, { ifVersion: version }).catch(() => false)) gone += 1;
      }
      return gone;
    },
    async forget(tenantId) {
      for (const { id } of await entries({ tenantId })) await documents.delete(scope(), BUNDLES, id);
    },
  };
}
