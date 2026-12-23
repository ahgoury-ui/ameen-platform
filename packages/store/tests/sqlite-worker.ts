/** Started by sqlite-files.test.ts: one more process working on the same file. Prints the ids of the jobs it completed. */
import { platformScope, tenantScope } from '@ameen/kernel';
import { SqliteStore } from '../src/index.js';

const [path = '', workerId = ''] = process.argv.slice(2);
const { storage, platform } = new SqliteStore({ path, durable: false });
const scope = tenantScope('tenant-a');
const done: string[] = [];
for (let n = 0; n < 50; n += 1) {
  await storage.kv.increment(scope, 'n', 'count', 1);
  await storage.events.append(scope, 's', [{ type: 'e', data: { workerId, n } }]);
  for (const job of await storage.jobs.lease(scope, 'q', { workerId, leaseMs: 60_000, limit: 2 })) {
    done.push(job.id);
    await storage.jobs.complete(scope, job);
  }
}
await platform.close(platformScope());
console.log(JSON.stringify(done));
