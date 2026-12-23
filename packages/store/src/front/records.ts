import {
  bindTenantContext, tenantIdOf,
  type DocumentQuery, type DocumentStore, type EventLog, type JsonObject, type JsonValue, type KeyValueStore, type KvEntry, type NewEvent, type Page,
  type StoredDocument, type StoredEvent, type StreamBounds, type TenantScope, type WriteCondition,
} from '@ameen/kernel';
import type { Backend, DocumentRow, EventRow, KvRow } from '../backend.js';
import { StreamPump, type ChangeFeed, type ErrorHandler } from '../changes.js';
import {
  MAX_DURATION_MS, checkInteger, checkJson, checkKey, checkName, checkObject, checkOptionalInteger, checkPrimitives, conflict, decodeCursor, encodeCursor, invalid, iso, keyRange,
  pageLimit, toPage, type StoreLimits,
} from './checks.js';
import { encodeField, encodeFilter, indexFields } from './fields.js';
import { decodeText } from './text.js';

export interface FrontParts {
  readonly backend: Backend;
  readonly feed: ChangeFeed;
  readonly limits: StoreLimits;
  readonly onError: ErrorHandler;
}

const parse = <T extends JsonValue>(json: string): T => JSON.parse(json) as T;
const versionOf = (options: WriteCondition | undefined): number | undefined => checkOptionalInteger(options?.ifVersion, 'ifVersion', 0);

function kvEntry<T extends JsonValue>(row: KvRow): KvEntry<T> {
  const entry = { key: decodeText(row.key), value: parse<T>(row.value), version: row.version };
  return row.expiresAt === null ? entry : { ...entry, expiresAt: iso(row.expiresAt) };
}

export function keyValueFront({ backend, limits }: FrontParts): KeyValueStore {
  const { kv } = backend;
  return {
    async get<T extends JsonValue>(scope: TenantScope, namespace: string, key: string) {
      const row = await kv.get(tenantIdOf(scope), checkName(namespace, 'namespace'), checkKey(key, 'key'));
      return row && kvEntry<T>(row);
    },
    async set(scope, namespace, key, value, options) {
      const tenantId = tenantIdOf(scope);
      const json = checkJson(value, 'value', limits);
      const ttlMs = checkOptionalInteger(options?.ttlMs, 'ttlMs', 1, MAX_DURATION_MS);
      const row = await kv.write(tenantId, checkName(namespace, 'namespace'), checkKey(key, 'key'), versionOf(options), (_, now) => ({
        value: json,
        expiresAt: ttlMs === undefined ? null : now + ttlMs,
      }));
      return row.version;
    },
    async delete(scope, namespace, key, options) {
      return kv.delete(tenantIdOf(scope), checkName(namespace, 'namespace'), checkKey(key, 'key'), versionOf(options));
    },
    async list(scope, namespace, options = {}) {
      const rows = await kv.list(tenantIdOf(scope), checkName(namespace, 'namespace'), keyRange('kv', options));
      return toPage(rows, pageLimit(options), (row) => encodeCursor('kv', [row.key]), (row) => kvEntry(row));
    },
    async increment(scope, namespace, key, by, options) {
      const tenantId = tenantIdOf(scope);
      if (!Number.isFinite(by)) throw invalid('by must be a finite number');
      const ttlMs = checkOptionalInteger(options?.ttlMs, 'ttlMs', 1, MAX_DURATION_MS);
      const row = await kv.write(tenantId, checkName(namespace, 'namespace'), checkKey(key, 'key'), undefined, (current, now) => {
        if (!current) return { value: JSON.stringify(by), expiresAt: ttlMs === undefined ? null : now + ttlMs };
        const total: unknown = parse(current.value);
        if (typeof total !== 'number') throw conflict('the entry to increment is not a number');
        if (!Number.isFinite(total + by)) throw invalid('the total is out of range');
        return { value: JSON.stringify(total + by), expiresAt: current.expiresAt };
      });
      return parse<number>(row.value);
    },
  };
}

function storedDocument<T extends JsonObject>(row: DocumentRow): StoredDocument<T> {
  return { id: decodeText(row.id), value: parse<T>(row.value), version: row.version, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) };
}

export function documentFront({ backend, limits }: FrontParts): DocumentStore {
  const { documents } = backend;
  return {
    async get<T extends JsonObject>(scope: TenantScope, collection: string, id: string) {
      const row = await documents.get(tenantIdOf(scope), checkName(collection, 'collection'), checkKey(id, 'id'));
      return row && storedDocument<T>(row);
    },
    async put<T extends JsonObject>(scope: TenantScope, collection: string, id: string, value: T, options?: WriteCondition) {
      const tenantId = tenantIdOf(scope);
      const json = checkObject(value, 'document', limits);
      const row = await documents.put(tenantId, checkName(collection, 'collection'), checkKey(id, 'id'), json, indexFields(value), versionOf(options));
      return storedDocument<T>(row);
    },
    async delete(scope, collection, id, options) {
      return documents.delete(tenantIdOf(scope), checkName(collection, 'collection'), checkKey(id, 'id'), versionOf(options));
    },
    async query<T extends JsonObject>(scope: TenantScope, collection: string, query: DocumentQuery = {}): Promise<Page<StoredDocument<T>>> {
      const tenantId = tenantIdOf(scope);
      const limit = pageLimit(query);
      checkPrimitives(query.where ?? {}, 'where');
      const orderBy = query.orderBy && encodeField(query.orderBy.field);
      const descending = query.orderBy?.direction === 'desc';
      // A cursor continues one ordering only; under another one it would skip or repeat documents.
      const kind = `doc:${orderBy ?? ''}:${descending ? 'desc' : 'asc'}`;
      const [sort, id] = query.cursor === undefined ? [] : decodeCursor(kind, query.cursor, 2);
      const after = sort === undefined || id === undefined ? undefined : { sort, id };
      const rows = await documents.query(tenantId, checkName(collection, 'collection'), { where: encodeFilter(query.where), orderBy, descending, after, fetch: limit + 1 });
      return toPage(rows, limit, (row) => encodeCursor(kind, [row.sort, row.id]), (row) => storedDocument<T>(row));
    },
  };
}

export function eventFront({ backend, feed, limits, onError }: FrontParts): EventLog {
  const { events } = backend;
  const stored = (stream: string, row: EventRow): StoredEvent => ({
    stream, sequence: row.sequence, type: decodeText(row.type), data: parse(row.data), recordedAt: iso(row.recordedAt),
  });
  return {
    async append(scope: TenantScope, stream: string, items: readonly NewEvent[], options?: { readonly expectedSequence?: number }) {
      const tenantId = tenantIdOf(scope);
      const name = checkName(stream, 'stream');
      if (!Array.isArray(items) || items.length === 0) throw invalid('append needs at least one event');
      const rows = items.map(({ type, data }) => ({ type: checkName(type, 'event type'), data: checkObject(data, 'event data', limits) }));
      const last = await events.append(tenantId, name, rows, checkOptionalInteger(options?.expectedSequence, 'expectedSequence', 0));
      feed.publish({ tenantId, stream: name, sequence: last });
      return last;
    },
    async read(scope, stream, options) {
      const after = checkInteger(options?.afterSequence ?? 0, 'afterSequence', 0);
      const rows = await events.read(tenantIdOf(scope), checkName(stream, 'stream'), after, checkOptionalInteger(options?.limit, 'limit', 1));
      return rows.map((row) => stored(stream, row));
    },
    async bounds(scope, stream): Promise<StreamBounds> {
      return events.bounds(tenantIdOf(scope), checkName(stream, 'stream'));
    },
    async trim(scope, stream, beforeSequence) {
      return events.trim(tenantIdOf(scope), checkName(stream, 'stream'), checkInteger(beforeSequence, 'beforeSequence', 0));
    },
    async subscribe(scope, stream, listener) {
      const tenantId = tenantIdOf(scope);
      const name = checkName(stream, 'stream');
      // The listener runs for the subscriber's tenant, whoever appends and whatever timer delivers.
      const deliver = bindTenantContext((row: EventRow) => listener(stored(stream, row)));
      const { last } = await events.bounds(tenantId, name);
      const pump = new StreamPump(last, (after, limit) => events.read(tenantId, name, after, limit), deliver, onError);
      const leave = await feed.join((change) => {
        if (change.stream === name && change.tenantId === tenantId) pump.signal();
      });
      // An append between reading the bounds and joining the feed was not announced to this consumer.
      pump.signal();
      return async () => {
        leave();
        await pump.stop();
      };
    },
  };
}

