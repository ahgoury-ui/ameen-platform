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

const BUNDLES = 'control.bundles';
/** From here on an upload whose request was never made, or an application that never ended, is taken to have been cut off. */
const CUT_OFF_MS = 60 * 60_000;

interface Entry {
  readonly tenantId: string;
  readonly takenAt: string;
  /** The requests that name it. */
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

export function createBundleShelf(deps: ControlPlaneDeps, bundles: Bundles): BundleShelf {
  const { storage: { documents }, reservedScope, policy, clock } = deps;
  const scope = () => reservedScope(platformScope());
  const docId = (tenantId: string, digest: string): string => `${tenantId}.${digest.slice('sha-256:'.length)}`;
  const entries = (where?: JsonObject) => allOf((cursor) => documents.query<JsonObject>(scope(), BUNDLES, { limit: 20, ...(where === undefined ? {} : { where: where as Record<string, string> }), ...(cursor === undefined ? {} : { cursor }) }));

  const waited = async (changeId: string): Promise<boolean> => {
    const change = await policy.approvals.get(scope(), changeId);
    const before = (time: string | undefined): boolean => clock.now() < Date.parse(time ?? '');
    if (change?.status === 'pending') return before(change.expiresAt);
    if (change?.status === 'approved') return before(change.applyBy);
    return change?.status === 'applying' && clock.now() - Date.parse(change.applyingSince ?? '') < CUT_OFF_MS;
  };

  return {
    async take(tenantId, value) {
      const bundle = await openBundle(deps, value, tenantId);
      checkParts(bundles.parts, bundle.content);
      const { content } = bundle.manifest;
      const found = await documents.get<JsonObject>(scope(), BUNDLES, docId(tenantId, content));
      const entry: Entry = { tenantId, takenAt: isoTimestamp(clock), changes: (found?.value as unknown as Entry | undefined)?.changes ?? [], bundle: JSON.parse(canonicalJson(bundle as unknown as JsonValue)) as JsonValue };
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
      if (found && (found.value as unknown as Entry).changes.length === 0) await documents.delete(scope(), BUNDLES, docId(tenantId, digest), { ifVersion: found.version });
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
      for (const { id, value, version } of await entries()) {
        const { changes, takenAt } = value as unknown as Entry;
        if (clock.now() - Date.parse(takenAt) < CUT_OFF_MS && changes.length === 0) continue;
        if ((await Promise.all(changes.map(waited))).includes(true)) continue;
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
