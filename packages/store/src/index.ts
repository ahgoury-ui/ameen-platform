/**
 * @ameen/store: tenant-scoped storage. Three adapters behind the kernel's StoragePort and
 * PlatformStoragePort, and the conformance suite every adapter must pass. Only `server` constructs
 * adapters. See docs/guides/store.md.
 */
export type { StoreAdapter, StoreOptions } from './front/index.js';
export type { StorePlatformPort, WatchOptions } from './front/platform.js';
export type { StoreLimits } from './front/checks.js';
export { MemoryStore } from './memory/store.js';
export { SqliteStore, type SqliteStoreOptions } from './sqlite/store.js';
export { PostgresStore, type PostgresStoreOptions } from './postgres/store.js';
export { makePostgresRoles, type PostgresRolesOptions } from './postgres/roles.js';
export { storeConformance } from './conformance/index.js';
export type { ConformanceCase, ConformanceGroup, ConformanceTarget } from './conformance/index.js';
export { openCopySource, openCopyTarget } from './copy/index.js';
export type { CopyPlace, CopyRow, CopyShape, CopySource, CopyTable, CopyTarget, CopyValue } from './copy/index.js';
export type { KeysState, SealingOptions, SealingPlan } from './sealed/keyrings.js';
export type { StoreKeys } from './sealed/tenant-keys.js';
