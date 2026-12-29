/**
 * The wrapping keys of tenants kept in the store itself, each among the rows of its tenant, sealed
 * under the wrapping key of the deployment. Every node has them without a place of its own to
 * share. The price: a backup of the database holds them, so a tenant that was erased is readable
 * again in a backup from before, for whoever also has the deployment's key. A directory apart from
 * the database, or a key service outside, does not have that price (decision 0117).
 */
import { ErrorCodes, PlatformError, isPlatformError, keepKey, takeKey, type AeadKey, type KeptKey, type KeyVault, type TenantId } from '@ameen/kernel';
import type { KvBackend } from '../backend.js';

const NAMESPACE = 'store.keys';
const PREFIX = 'wrapping.';
const ALL = { from: PREFIX, until: 'wrapping/', after: undefined, fetch: 1000 };
const refusedAs = (code: string) => (error: unknown): undefined => {
  if (isPlatformError(error) && error.code === code) return undefined;
  throw error;
};

export function storeKeyVault(kv: KvBackend, wrapping: readonly AeadKey[], adoptUnsealed = false, onError: (error: unknown) => void = () => undefined): KeyVault {
  const write = (tenantId: TenantId, version: number, key: Uint8Array, ifVersion: number | undefined): Promise<unknown> =>
    kv.write(tenantId, NAMESPACE, `${PREFIX}${version}`, ifVersion, () => ({ value: JSON.stringify(keepKey(wrapping, tenantId, version, key)), expiresAt: null }));
  const open = async (tenantId: TenantId, version: number, value: string, rowVersion: number): Promise<Uint8Array> => {
    const { key, renew } = takeKey(wrapping, tenantId, version, JSON.parse(value) as KeptKey, { adoptUnsealed });
    // Sealed under an earlier key of the deployment: sealed again under the first, over the row that was read and over no other. A tenant that was erased and made again since has a key of its own there.
    if (renew) await write(tenantId, version, key, rowVersion).catch(refusedAs(ErrorCodes.CONFLICT)).catch(onError);
    return key;
  };
  return {
    async read(tenantId) {
      const rows = await kv.list(tenantId, NAMESPACE, ALL);
      const found = await Promise.all(rows.map(async (row) => ({ version: Number(row.key.slice(PREFIX.length)), key: await open(tenantId, Number(row.key.slice(PREFIX.length)), row.value, row.version) })));
      return found.sort((a, b) => a.version - b.version);
    },
    async add(tenantId, version, key) {
      // Only if there is none: a node that was first keeps its key.
      await write(tenantId, version, key, 0).catch(refusedAs(ErrorCodes.CONFLICT));
      const row = await kv.get(tenantId, NAMESPACE, `${PREFIX}${version}`);
      return open(tenantId, version, row?.value ?? 'null', row?.version ?? 0);
    },
    async remove(tenantId) {
      // A tenant that is being erased takes no deletion like this one: there the erasure has removed the rows under its mark before it comes here.
      for (const row of await kv.list(tenantId, NAMESPACE, ALL)) await kv.delete(tenantId, NAMESPACE, row.key, undefined).catch(refusedAs(ErrorCodes.NOT_FOUND));
      if ((await kv.list(tenantId, NAMESPACE, { ...ALL, fetch: 1 })).length > 0) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'key service: a key of this tenant could not be destroyed');
    },
  };
}
