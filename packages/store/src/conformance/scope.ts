import assert from 'node:assert/strict';
import {
  ErrorCodes, isPlatformError, withTenant,
  type JobLease, type LeasedJob, type PlatformScope, type PlatformStoragePort, type StoragePort, type TenantDirectory, type TenantRegistry, type TenantScope,
} from '@ameen/kernel';
import { refused, sampleTenant, type CaseDefinition } from './harness.js';

/*
 * One call per port method. The types demand an entry for every method of both ports, so a method
 * added to the kernel does not compile here until it has one, and is then covered by every case below.
 */
type Calls<Port, Scope, Root> = { readonly [M in keyof Port]-?: (port: Root, scope: Scope) => Promise<unknown> };
type TenantCalls = { readonly [S in keyof StoragePort]-?: Calls<StoragePort[S], TenantScope, StoragePort> };
type PlatformMethods = Omit<PlatformStoragePort, 'tenants' | 'directory'>;

const lease: JobLease = { jobId: 'job_000001', queue: 'q', leaseToken: 'token', leaseExpiresAt: '2026-01-01T00:00:00.000Z' };
const job: LeasedJob = { ...lease, id: lease.jobId, payload: {}, status: 'leased', attempts: 1, createdAt: lease.leaseExpiresAt };
const nothing = (): void => {};

const TENANT_CALLS: TenantCalls = {
  kv: {
    get: (port, scope) => port.kv.get(scope, 'n', 'k'),
    set: (port, scope) => port.kv.set(scope, 'n', 'k', 1),
    delete: (port, scope) => port.kv.delete(scope, 'n', 'k'),
    list: (port, scope) => port.kv.list(scope, 'n'),
    increment: (port, scope) => port.kv.increment(scope, 'n', 'c', 1),
  },
  documents: {
    get: (port, scope) => port.documents.get(scope, 'c', 'i'),
    put: (port, scope) => port.documents.put(scope, 'c', 'i', {}),
    delete: (port, scope) => port.documents.delete(scope, 'c', 'i'),
    query: (port, scope) => port.documents.query(scope, 'c'),
  },
  events: {
    append: (port, scope) => port.events.append(scope, 's', [{ type: 't', data: {} }]),
    read: (port, scope) => port.events.read(scope, 's'),
    bounds: (port, scope) => port.events.bounds(scope, 's'),
    trim: (port, scope) => port.events.trim(scope, 's', 1),
    subscribe: (port, scope) => port.events.subscribe(scope, 's', nothing),
  },
  jobs: {
    enqueue: (port, scope) => port.jobs.enqueue(scope, { queue: 'q', payload: {} }),
    lease: (port, scope) => port.jobs.lease(scope, 'q', { workerId: 'w', leaseMs: 1000 }),
    claimed: (port, scope) => port.jobs.claimed(scope, lease),
    extend: (port, scope) => port.jobs.extend(scope, job, 1000),
    complete: (port, scope) => port.jobs.complete(scope, job),
    fail: (port, scope) => port.jobs.fail(scope, job, { error: 'e' }),
    get: (port, scope) => port.jobs.get(scope, 'job_000001'),
    purge: (port, scope) => port.jobs.purge(scope, { createdBefore: '2026-01-01T00:00:00Z' }),
  },
  vectors: {
    upsert: (port, scope) => port.vectors.upsert(scope, 'c', [{ id: 'i', vector: [1], metadata: {} }]),
    query: (port, scope) => port.vectors.query(scope, 'c', { vector: [1], topK: 1 }),
    delete: (port, scope) => port.vectors.delete(scope, 'c', ['i']),
  },
  blobs: {
    put: (port, scope) => port.blobs.put(scope, 'k', new Uint8Array(1)),
    get: (port, scope) => port.blobs.get(scope, 'k'),
    delete: (port, scope) => port.blobs.delete(scope, 'k'),
    list: (port, scope) => port.blobs.list(scope),
  },
  holdings: {
    list: (port, scope) => port.holdings.list(scope, 'kv'),
  },
};

const REGISTRY_CALLS: Calls<TenantRegistry, PlatformScope, PlatformStoragePort> = {
  get: (port, scope) => port.tenants.get(scope, sampleTenant('tenant-a').id),
  put: (port, scope) => port.tenants.put(scope, sampleTenant('tenant-a')),
  list: (port, scope) => port.tenants.list(scope),
  erase: (port, scope) => port.tenants.erase(scope, sampleTenant('tenant-gone').id),
};
const DIRECTORY_CALLS: Calls<TenantDirectory, PlatformScope, PlatformStoragePort> = {
  resolve: (port, scope) => port.directory.resolve(scope, 'host', 'h'),
  bind: (port, scope) => port.directory.bind(scope, 'host', 'h', sampleTenant('tenant-a').id),
  unbind: (port, scope) => port.directory.unbind(scope, 'host', 'h'),
};
/** `close` is last, because the cases call these in order on one store. */
const PLATFORM_CALLS: Calls<PlatformMethods, PlatformScope, PlatformStoragePort> = {
  leaseJobs: (port, scope) => port.leaseJobs(scope, ['q'], { workerId: 'w', leaseMs: 1000 }),
  watch: (port, scope) => port.watch(scope, '', nothing),
  migrate: (port, scope) => port.migrate(scope),
  ready: (port, scope) => port.ready(scope),
  close: (port, scope) => port.close(scope),
};

type Listed<Port, Scope> = readonly (readonly [name: string, call: (port: Port, scope: Scope) => Promise<unknown>])[];

const list = <Port, Scope>(prefix: string, calls: Readonly<Record<string, (port: Port, scope: Scope) => Promise<unknown>>>): Listed<Port, Scope> =>
  Object.entries(calls).map(([name, call]) => [`${prefix}${name}`, call] as const);

const tenantCalls: Listed<StoragePort, TenantScope> = Object.entries(TENANT_CALLS).flatMap(([name, calls]) => list<StoragePort, TenantScope>(`${name}.`, calls));
const platformCalls: Listed<PlatformStoragePort, PlatformScope> = [
  ...list('tenants.', REGISTRY_CALLS), ...list('directory.', DIRECTORY_CALLS), ...list<PlatformStoragePort, PlatformScope>('', PLATFORM_CALLS),
];

/** Every function reachable on a port object, by its dotted name. */
function methodsOf(port: object, prefix = ''): string[] {
  return Object.entries(port).flatMap(([name, member]) => (typeof member === 'function' ? [`${prefix}${name}`] : methodsOf(member as object, `${prefix}${name}.`)));
}

const VIOLATION = ErrorCodes.TENANT_SCOPE_VIOLATION;

/** Values that look like a scope to careless code, and are not one. */
const forgeries = (real: object): readonly unknown[] => [undefined, null, 'tenant-a', { tenantId: 'tenant-a' }, { ...real, tenantId: 'tenant-a' }, JSON.parse(JSON.stringify(real)), Object.create(real)];

/** Runs a call that may be refused for reasons of its own, such as a lease that nobody holds. */
async function outcome(call: Promise<unknown>): Promise<unknown> {
  try {
    return await call;
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return undefined;
    throw error;
  }
}

export const scopeCases: readonly CaseDefinition[] = [
  {
    name: 'the suite calls every method the adapter offers, and the adapter offers every method of the ports',
    async body({ storage, platform }) {
      assert.deepEqual(methodsOf(storage).sort(), tenantCalls.map(([name]) => name).sort());
      assert.deepEqual(methodsOf(platform).sort(), platformCalls.map(([name]) => name).sort());
    },
  },
  {
    name: 'every tenant method refuses a forged scope and the platform scope',
    async body({ storage, a, root }) {
      for (const [name, call] of tenantCalls) {
        for (const forged of [...forgeries(a), root]) await refused(() => call(storage, forged as TenantScope), VIOLATION, name);
      }
    },
  },
  {
    name: 'every tenant method refuses, inside one tenant\'s flow, the scope of another',
    async body({ storage, a, b }) {
      for (const [name, call] of tenantCalls) {
        await withTenant(sampleTenant('tenant-b'), () => refused(() => call(storage, a), VIOLATION, name));
      }
      await withTenant(sampleTenant('tenant-b'), () => storage.kv.set(b, 'n', 'k', 1));
    },
  },
  {
    name: 'every platform method refuses a forged scope, a tenant scope and any use inside a tenant flow',
    async body({ platform, a, root }) {
      for (const [name, call] of platformCalls) {
        for (const forged of [...forgeries(root), a]) await refused(() => call(platform, forged as PlatformScope), VIOLATION, name);
        await withTenant(sampleTenant('tenant-a'), () => refused(() => call(platform, root), VIOLATION, name));
      }
    },
  },
  {
    name: 'every method works with a real scope, and none returns a stream that this suite does not consume',
    async body({ storage, platform, a, root }) {
      const results = [];
      for (const [name, call] of tenantCalls) results.push([name, await outcome(call(storage, a))] as const);
      for (const [name, call] of platformCalls) results.push([name, await outcome(call(platform, root))] as const);
      for (const [name, result] of results) {
        // A stream must be bound with bindTenantIterable, and a case must consume it outside the flow and inside another tenant's.
        const streams = typeof result === 'object' && result !== null && Symbol.asyncIterator in result;
        assert.equal(streams, false, `${name} returns an async iterable: add cases that consume it outside its flow and in another tenant's`);
      }
    },
  },
];
