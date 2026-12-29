/** Sealing on the memory store and on SQLite: the conformance suite once more, and the cases of sealing itself. */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';
import { createLocalKeyService, memoryKeyVault, type KeyServicePort } from '@ameen/kernel';
import type { Backend } from '../src/backend.js';
import { openFront } from '../src/front/index.js';
import { MemoryStore, SqliteStore, type ConformanceTarget, type StoreAdapter } from '../src/index.js';
import { memoryBackend } from '../src/memory/store.js';
import { carry } from './copy-kit.js';
import { registerConformance, sqliteTarget, temporaryDirectory } from './helpers.js';
import { dump, root, sealedCases, type World } from './sealed-kit.js';

/** The suite asks by any field, so every field stays in the index; all else is sealed. */
const EVERY_FIELD = { indexed: () => 'all' as const };
function sealedTarget(target: ConformanceTarget): ConformanceTarget {
  let keys: KeyServicePort = createLocalKeyService(memoryKeyVault());
  return {
    persistent: target.persistent,
    reset: async () => (keys = createLocalKeyService(memoryKeyVault()), target.reset()),
    open: (options) => target.open({ ...options, sealing: { keys, plan: EVERY_FIELD } }),
  };
}

const directory = temporaryDirectory();
after(() => directory.remove());
registerConformance('memory, sealed', sealedTarget({ persistent: false, reset: async () => {}, open: async (options) => new MemoryStore(options) }));
registerConformance('sqlite, sealed', sealedTarget(sqliteTarget(join(directory.path))));

type Call = readonly [part: keyof Backend, method: string, args: readonly unknown[]];

/** A backend that remembers every row it was given, as it was given: the rows of a store that has no file. */
function remembering(backend: Backend, calls: Call[]): Backend {
  const kept = new Set(['kv.write', 'documents.put', 'events.append', 'jobs.enqueue', 'blobs.put', 'vectors.upsert', 'platform.putTenant']);
  const parts = Object.entries(backend).map(([part, methods]: [string, object]) => [part, Object.fromEntries(Object.entries(methods).map(([name, method]: [string, (...args: unknown[]) => Promise<unknown>]) => [name, async (...args: unknown[]) => {
    if (!kept.has(`${part}.${name}`)) return method(...args);
    if (name !== 'write') return calls.push([part as keyof Backend, name, args]), method(...args);
    // What a key-value entry becomes is decided inside the write: the row that came out of it is remembered.
    const row = (await method(...args)) as { readonly value: string; readonly expiresAt: number | null };
    calls.push([part as keyof Backend, name, [args[0], args[1], args[2], undefined, () => ({ value: row.value, expiresAt: row.expiresAt })]]);
    return row;
  }]))]);
  return Object.fromEntries(parts) as Backend;
}

async function memoryWorld(): Promise<World> {
  let calls: Call[] = [];
  let made = memoryBackend();
  const broken = { yes: false };
  /** An erasure that is stopped before the rows go, but not before the keys do. */
  const stopping = (whole: Backend): Backend => ({ ...whole, holdings: { ...whole.holdings, erase: async (tenantId, mark, namespace) => {
    if (broken.yes && namespace === undefined) throw new Error('this test stops the erasure here');
    return whole.holdings.erase(tenantId, mark, namespace);
  } } });
  let backend = stopping(remembering(made.backend, calls));
  const opened: StoreAdapter[] = [];
  const again = async (from: readonly Call[]): Promise<void> => {
    made = memoryBackend();
    calls = [];
    backend = stopping(remembering(made.backend, calls));
    for (const [part, method, args] of from) await (backend[part] as unknown as Record<string, (...args: readonly unknown[]) => Promise<unknown>>)[method]?.(...args);
  };
  const text = (value: unknown): string => (value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : typeof value === 'function' ? JSON.stringify((value as () => unknown)()) : JSON.stringify(value));
  return {
    open: async (options = {}) => (opened.push(openFront(backend, made.source, options)), opened.at(-1) as StoreAdapter),
    rows: async () => calls.map(([, , args]) => args.map(text).join(' ')).join('\n'),
    backup: async () => {
      const copy = [...calls];
      return { restore: () => again(copy) };
    },
    breakErasure: async () => void (broken.yes = true),
    end: async () => void (await Promise.all(opened.map((store) => store.platform.close(root).catch(() => undefined)))),
  };
}
sealedCases('memory', memoryWorld);

let files = 0;
async function sqliteWorld(): Promise<World> {
  let path = join(directory.path, `sealed-${(files += 1)}.db`);
  const first = new SqliteStore({ path, durable: false });
  await first.platform.migrate(root);
  await first.platform.close(root);
  const opened: StoreAdapter[] = [];
  return {
    open: async (options = {}) => (opened.push(new SqliteStore({ ...options, path, pollMs: 10, durable: false })), opened.at(-1) as StoreAdapter),
    rows: () => dump({ kind: 'sqlite', path }),
    backup: async () => {
      const copy = `${path}.backup.db`;
      await (await carry({ kind: 'sqlite', path }, { kind: 'sqlite', path: copy })).publish();
      return { restore: async () => void (path = copy) };
    },
    breakErasure: async () => {
      const database = new DatabaseSync(path);
      database.exec(`CREATE TRIGGER stop_erasure BEFORE DELETE ON kv WHEN OLD.namespace <> 'store.keys' BEGIN SELECT RAISE(ABORT, 'this test stops the erasure here'); END`);
      database.close();
    },
    end: async () => void (await Promise.all(opened.map((store) => store.platform.close(root).catch(() => undefined)))),
  };
}
sealedCases('sqlite', sqliteWorld);
