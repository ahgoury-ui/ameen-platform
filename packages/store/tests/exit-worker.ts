/** Started by lifecycle tests: closes a store that still has a subscription and a watch, and must then end by itself. */
import { platformScope, tenantScope } from '@ameen/kernel';
import { MemoryStore, PostgresStore, SqliteStore, type StoreAdapter } from '../src/index.js';

const [adapter, where = ''] = process.argv.slice(2);
const store: StoreAdapter = adapter === 'memory' ? new MemoryStore() : adapter === 'sqlite' ? new SqliteStore({ path: where }) : new PostgresStore({ url: where });
const scope = tenantScope('tenant-a');
let heard = 0;
if (adapter === 'sqlite') await store.platform.migrate(platformScope());
await store.storage.events.subscribe(scope, 'exit', () => (heard += 1));
await store.platform.watch(platformScope(), 'exit', () => (heard += 1));
await store.storage.events.append(scope, 'exit', [{ type: 'e', data: {} }]);
while (heard < 2) await new Promise((resolve) => setTimeout(resolve, 5));
await store.platform.close(platformScope());
console.log('closed');
