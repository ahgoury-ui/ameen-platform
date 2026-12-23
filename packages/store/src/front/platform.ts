import {
  assertPlatformScope, bindTenantContext, parseTenantId,
  type ChangeNotice, type PlatformScope, type PlatformStoragePort, type Tenant, type TenantDirectory, type TenantRegistry,
} from '@ameen/kernel';
import { checkKey, checkName, checkObject, checkOptionalInteger, conflict, decodeCursor, encodeCursor, invalid, iso, pageLimit, toPage } from './checks.js';
import type { FrontParts } from './records.js';
import { decodeText, encodeText } from './text.js';
import { leaseRequest } from './work.js';

const MAX_QUEUES = 100;

function registryFront({ backend: { platform }, limits }: FrontParts): TenantRegistry {
  return {
    async get(scope, tenantId) {
      assertPlatformScope(scope);
      const row = await platform.getTenant(parseTenantId(tenantId));
      return row && { tenant: JSON.parse(row.value) as Tenant, version: row.version };
    },
    async put(scope, tenant, options) {
      assertPlatformScope(scope);
      const json = checkObject({ ...tenant } as never, 'tenant', limits);
      return platform.putTenant(parseTenantId(tenant.id), json, checkOptionalInteger(options?.ifVersion, 'ifVersion', 0));
    },
    async list(scope, options = {}) {
      assertPlatformScope(scope);
      const limit = pageLimit(options);
      const after = options.cursor === undefined ? undefined : decodeCursor('tenant', options.cursor, 1)[0];
      const rows = await platform.listTenants(after, limit + 1);
      return toPage(rows, limit, (row) => encodeCursor('tenant', [row.tenantId]), (row) => JSON.parse(row.value) as Tenant);
    },
  };
}

function directoryFront({ backend: { platform } }: FrontParts): TenantDirectory {
  return {
    async resolve(scope, kind, key) {
      assertPlatformScope(scope);
      const found = await platform.resolve(checkName(kind, 'kind'), checkKey(key, 'directory key'));
      return found === undefined ? undefined : parseTenantId(found);
    },
    async bind(scope, kind, key, tenantId) {
      assertPlatformScope(scope);
      const id = parseTenantId(tenantId);
      const owner = await platform.bind(checkName(kind, 'kind'), checkKey(key, 'directory key'), id);
      if (owner !== id) throw conflict('the directory key belongs to another tenant');
    },
    async unbind(scope, kind, key) {
      assertPlatformScope(scope);
      return platform.unbind(checkName(kind, 'kind'), checkKey(key, 'directory key'));
    },
  };
}

export function platformFront(parts: FrontParts): PlatformStoragePort {
  const { backend, feed, onError } = parts;
  return {
    tenants: registryFront(parts),
    directory: directoryFront(parts),
    async leaseJobs(scope, queues, options) {
      assertPlatformScope(scope);
      if (!Array.isArray(queues) || queues.length > MAX_QUEUES) throw invalid(`leaseJobs takes up to ${MAX_QUEUES} queues`);
      const names = [...new Set(queues.map((queue: string) => checkName(queue, 'queue')))];
      const request = leaseRequest(options);
      if (names.length === 0) return [];
      const rows = await backend.platform.leaseJobs(names, request);
      return rows.map((row) => ({
        tenantId: parseTenantId(row.tenantId),
        lease: { jobId: row.jobId, queue: decodeText(row.queue), leaseToken: row.leaseToken, leaseExpiresAt: iso(row.leaseExpiresAt) },
      }));
    },
    async watch(scope: PlatformScope, streamPrefix: string, listener: (notice: ChangeNotice) => void) {
      assertPlatformScope(scope);
      if (typeof streamPrefix !== 'string') throw invalid('the stream prefix must be a text');
      const prefix = encodeText(streamPrefix);
      // Bound to no tenant: a notice may be delivered from inside the flow of whoever appended.
      const deliver = bindTenantContext(listener);
      let stopped = false;
      const leave = await feed.join((change) => {
        if (!change.stream.startsWith(prefix)) return;
        const notice = { tenantId: parseTenantId(change.tenantId), stream: decodeText(change.stream), sequence: change.sequence };
        // Not in the appender's call stack: a slow or failing listener must not hold up or fail the append.
        queueMicrotask(() => {
          try {
            if (!stopped) deliver(notice);
          } catch (error) {
            onError(error);
          }
        });
      });
      return async () => {
        stopped = true;
        leave();
      };
    },
    async migrate(scope) {
      assertPlatformScope(scope);
      return backend.platform.migrate();
    },
    async ready(scope) {
      assertPlatformScope(scope);
      await backend.platform.ready();
    },
    async close(scope) {
      assertPlatformScope(scope);
      await feed.close();
      await backend.platform.close();
    },
  };
}
