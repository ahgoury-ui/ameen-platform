import assert from 'node:assert/strict';
import {
  PlatformError, createManualClock, platformScope, tenantScope,
  type ErrorCode, type IdGenerator, type ManualClock, type PlatformScope, type PlatformStoragePort, type StoragePort, type Tenant, type TenantScope,
} from '@ameen/kernel';
import type { StoreAdapter, StoreOptions } from '../front/index.js';

/** What an adapter's test file supplies to run the suite. */
export interface ConformanceTarget {
  /** Whether data outlives a store object, so that a second one can open it. */
  readonly persistent: boolean;
  /** Leaves an empty, migrated store behind. Called before every case. */
  reset(): Promise<void>;
  /** Opens a store on the current data with these options. The suite closes it. */
  open(options: StoreOptions): Promise<StoreAdapter>;
}

/** `scope` and `isolation` are the groups that hold the tenant boundary. */
export type ConformanceGroup = 'scope' | 'isolation' | 'holdings' | 'kv' | 'documents' | 'events' | 'changes' | 'jobs' | 'vectors' | 'blobs' | 'platform' | 'text' | 'durability' | 'lifecycle';

export interface ConformanceCase {
  readonly group: ConformanceGroup;
  readonly name: string;
  run(): Promise<void>;
}

/** Ids in a fixed order that can start again, to give two tenants jobs with the same id. */
export interface RepeatableIds extends IdGenerator {
  restart(): void;
}

export interface CaseContext {
  readonly store: StoreAdapter;
  readonly storage: StoragePort;
  readonly platform: PlatformStoragePort;
  readonly a: TenantScope;
  readonly b: TenantScope;
  readonly root: PlatformScope;
  readonly clock: ManualClock;
  readonly ids: RepeatableIds;
  readonly persistent: boolean;
  /** Errors reported to `onError`. */
  readonly errors: PlatformError[];
  /** Another node on the same data. For an adapter that keeps data in the object, the same store. */
  another(): Promise<StoreAdapter>;
  /** A store with further options: on the same data if the adapter can, otherwise with its own. */
  openWith(options: StoreOptions): Promise<StoreAdapter>;
  /** Closes every open store and opens the data again. */
  reopen(): Promise<StoreAdapter>;
}

export interface CaseDefinition {
  readonly name: string;
  /** Skipped for adapters whose data ends with the object. */
  readonly persistentOnly?: boolean;
  readonly body: (context: CaseContext) => Promise<void>;
}

export const START = Date.parse('2026-01-01T00:00:00.000Z');

function repeatableIds(): RepeatableIds {
  let count = 0;
  return {
    next: (prefix) => `${prefix ?? 'id'}_${String((count += 1)).padStart(6, '0')}`,
    restart: () => {
      count = 0;
    },
  };
}

export function toCase(target: ConformanceTarget, group: ConformanceGroup, definition: CaseDefinition): ConformanceCase {
  const run = async (): Promise<void> => {
    await target.reset();
    const clock = createManualClock(START);
    const ids = repeatableIds();
    const errors: PlatformError[] = [];
    const opened: StoreAdapter[] = [];
    const open = async (options: StoreOptions = {}): Promise<StoreAdapter> => {
      const store = await target.open({ clock, ids, onError: (error) => errors.push(error), ...options });
      opened.push(store);
      return store;
    };
    const closeAll = async (): Promise<void> => {
      for (const store of opened.splice(0)) await store.platform.close(platformScope());
    };
    try {
      const store = await open();
      await definition.body({
        store, storage: store.storage, platform: store.platform, clock, ids, errors,
        a: tenantScope('tenant-a'), b: tenantScope('tenant-b'), root: platformScope(), persistent: target.persistent,
        another: () => (target.persistent ? open() : Promise.resolve(store)),
        openWith: open,
        reopen: async () => {
          await closeAll();
          return open();
        },
      });
    } finally {
      await closeAll();
    }
  };
  return { group, name: definition.name, run };
}

/** Asserts that a call is refused with exactly this code. */
export async function refused(call: Promise<unknown> | (() => Promise<unknown>), code: ErrorCode, label = ''): Promise<void> {
  let result: unknown;
  try {
    result = await (typeof call === 'function' ? call() : call);
  } catch (error) {
    assert.ok(error instanceof PlatformError, `${label} expected a PlatformError, got ${String(error)}`);
    assert.equal(error.code, code, `${label} ${error.message}`);
    return;
  }
  assert.fail(`${label} expected ${code}, but the call succeeded with ${JSON.stringify(result)}`);
}

/** Waits until `check` holds: for effects that arrive on their own time. */
export async function eventually(check: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) assert.fail(`did not happen in ${timeoutMs} ms: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Time for something to happen that must not. Longer than the poll interval test files configure. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

export function sampleTenant(id: string, displayName = id): Tenant {
  const at = new Date(START).toISOString();
  return {
    id: tenantScope(id).tenantId, displayName, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] },
    autonomyCeiling: 'L1', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at,
  };
}

/** Every item of a paged listing, page by page. */
export async function allPages<T>(page: (cursor: string | undefined) => Promise<{ readonly items: readonly T[]; readonly cursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const next = await page(cursor);
    items.push(...next.items);
    cursor = next.cursor;
  } while (cursor !== undefined);
  return items;
}
