/** Something in every table, for two tenants, with values that a careless copy would change. */
import { platformScope, tenantScope, type Tenant } from '@ameen/kernel';
import { openCopySource, openCopyTarget, type CopyPlace, type CopyRow, type CopyShape, type CopyTarget, type StoreAdapter } from '../src/index.js';

export const [a, b, root] = [tenantScope('tenant-a'), tenantScope('tenant-b'), platformScope()];
export const BYTES = Uint8Array.from({ length: 70_000 }, (_, at) => (at * 31) % 256);
const STRANGE = 'tab\t quote" \\ back\\slash é עברית العربية 🙂 \u2028 {"b":"YQ=="}';

export async function fill({ storage, platform }: StoreAdapter): Promise<void> {
  const at = new Date(0).toISOString();
  for (const scope of [a, b]) {
    const id = scope.tenantId;
    await platform.tenants.put(root, { id, displayName: STRANGE, mode: 'live', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at } as unknown as Tenant);
    await platform.directory.bind(root, 'host', `${id}.example`, id);
    await storage.kv.set(scope, 'names', STRANGE, { text: STRANGE, small: 1e-7, large: 9_007_199_254_740_991, none: null, b: 'YQ==' });
    await storage.kv.set(scope, 'names', 'short-lived', 1, { ttlMs: 3_600_000 });
    await storage.documents.put(scope, 'orders', 'o-1', { whose: id, total: 0.1, tags: [STRANGE] });
    await storage.events.append(scope, 'ledger', Array.from({ length: 60 }, (_, n) => ({ type: 'happened', data: { n, whose: id } })));
    await storage.events.append(scope, 'trimmed', [{ type: 'old', data: {} }, { type: 'kept', data: {} }]);
    await storage.events.trim(scope, 'trimmed', 2);
    await storage.jobs.enqueue(scope, { queue: 'mail', payload: { to: id }, dedupeKey: 'one', maxAttempts: 3 });
    await storage.vectors.upsert(scope, 'near', [{ id: 'v', vector: [0.1, 0.2, 0.3], metadata: { whose: id } }]);
    await storage.blobs.put(scope, 'file', BYTES, { contentType: 'application/pdf' });
    await storage.blobs.put(scope, 'empty', new Uint8Array(0));
  }
}

/** What the largest portion of a table holds, in characters and bytes, for portions of more than one row. */
export async function largestPortion(from: CopyPlace, name: string): Promise<{ readonly most: number; readonly rows: number }> {
  const source = await openCopySource(from);
  try {
    const table = source.shape.tables.find((one) => one.name === name);
    let [most, count] = [0, 0];
    if (table) for await (const rows of source.rows(table)) {
      count += rows.length;
      const size = rows.flat().reduce((sum: number, value) => sum + (typeof value === 'string' || value instanceof Uint8Array ? value.length : 0), 0);
      if (rows.length > 1) most = Math.max(most, size);
    }
    return { most, rows: count };
  } finally {
    await source.close();
  }
}

/** Wide rows in every table that can have them. */
export async function fillWide({ storage }: StoreAdapter): Promise<void> {
  for (let n = 0; n < 24; n += 1) {
    await storage.blobs.put(a, `wide-${n}`, new Uint8Array(512 * 1024).fill(n));
    const wide = { text: 'x'.repeat(512 * 1024) };
    await storage.documents.put(a, 'wide', `w-${n}`, wide);
    await storage.kv.set(a, 'wide', `w-${n}`, wide);
    await storage.events.append(a, 'wide', [{ type: 'wide', data: wide }]);
  }
}
/** Two portions of the promised size and the row that went over it: far below what was held without a bound. */
export const HELD_AT_MOST = 5 * 1024 * 1024;

/** Copies from one place into another, as a backup and a restore do, without a file between them. */
export async function carry(from: CopyPlace, into: CopyPlace, more: { readonly shape?: (shape: CopyShape) => CopyShape; readonly rows?: (table: string, rows: readonly CopyRow[]) => readonly CopyRow[] } = {}): Promise<CopyTarget> {
  const source = await openCopySource(from);
  let target: CopyTarget | undefined;
  try {
    target = await openCopyTarget(into, more.shape?.(source.shape) ?? source.shape);
    for (const table of source.shape.tables) for await (const rows of source.rows(table)) await target.write(table.name, more.rows?.(table.name, rows) ?? rows);
    await target.loaded();
    return target;
  } catch (error) {
    await target?.discard();
    throw error;
  } finally {
    await source.close();
  }
}
