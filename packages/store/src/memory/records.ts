import type { Clock } from '@ameen/kernel';
import type { BlobBackend, BlobRow, DocumentBackend, DocumentRow, EventBackend, EventRow, KvBackend, KvRow } from '../backend.js';
import { LOOK_PAGE, type Change, type ChangeSource } from '../changes.js';
import { checkVersion, conflict } from '../front/checks.js';
import { compareText } from '../front/text.js';
import { Partitions, Table, selectRange, type Held } from './partitions.js';

/*
 * Each method does its work without awaiting, so nothing can come between its reads and its writes.
 * That is what makes conditions, counters and leases atomic here.
 */

type Owned<R> = R & { readonly group: string };

export interface MemoryKv extends KvBackend, Held {
  sweep(limit: number): number;
  /** How many rows are held, expired ones included. */
  size(): number;
}

export function memoryKv(clock: Clock): MemoryKv {
  const data = new Partitions(() => new Table<Owned<KvRow>>());
  const live = (row: Owned<KvRow> | undefined): Owned<KvRow> | undefined => (row && (row.expiresAt === null || row.expiresAt > clock.now()) ? row : undefined);
  return {
    async get(tenantId, namespace, key) {
      const table = data.of(tenantId);
      const current = live(table.get(namespace, key));
      if (!current) table.delete(namespace, key);
      return current;
    },
    async write(tenantId, namespace, key, ifVersion, compute) {
      const table = data.of(tenantId);
      const current = live(table.get(namespace, key));
      checkVersion(current?.version ?? 0, ifVersion);
      const row = { group: namespace, key, version: (current?.version ?? 0) + 1, ...compute(current, clock.now()) };
      table.set([namespace, key], row);
      return row;
    },
    async delete(tenantId, namespace, key, ifVersion) {
      const table = data.of(tenantId);
      const current = live(table.get(namespace, key));
      checkVersion(current?.version ?? 0, ifVersion);
      return table.delete(namespace, key) && current !== undefined;
    },
    async list(tenantId, namespace, range) {
      const rows = data.of(tenantId).values().filter((row) => row.group === namespace && live(row));
      return selectRange(rows, (row) => row.key, range);
    },
    sweep(limit) {
      let removed = 0;
      for (const [tenantId, table] of data.entries()) {
        removed += table.prune((row) => !live(row), limit - removed);
        if (table.size === 0) data.drop(tenantId);
      }
      return removed;
    },
    groups: (tenantId, beginning = '') => data.of(tenantId).values().flatMap((row) => (live(row) && row.value.startsWith(beginning) ? [row.group] : [])),
    // One namespace is a part of the entries of the tenant: taken from the same place, so that it cannot be another tenant's.
    clear: (tenantId, group) => void data.of(tenantId).prune((row) => group === undefined || row.group === group, Number.MAX_SAFE_INTEGER),
    size: () => [...data.entries()].reduce((sum, [, table]) => sum + table.size, 0),
  };
}

export function memoryDocuments(clock: Clock): DocumentBackend & Held {
  const data = new Partitions(() => new Table<Owned<DocumentRow> & { readonly fields: Readonly<Record<string, string>> }>());
  return {
    async get(tenantId, collection, id) {
      return data.of(tenantId).get(collection, id);
    },
    async put(tenantId, collection, id, value, fields, ifVersion) {
      const table = data.of(tenantId);
      const current = table.get(collection, id);
      checkVersion(current?.version ?? 0, ifVersion);
      const now = clock.now();
      const row = { group: collection, id, value, fields: JSON.parse(fields), version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now };
      table.set([collection, id], row);
      return row;
    },
    async delete(tenantId, collection, id, ifVersion) {
      const table = data.of(tenantId);
      checkVersion(table.get(collection, id)?.version ?? 0, ifVersion);
      return table.delete(collection, id);
    },
    async query(tenantId, collection, { where, orderBy, descending, after, fetch }) {
      const direction = descending ? -1 : 1;
      const compare = (a: { sort: string; id: string }, b: { sort: string; id: string }): number => direction * (compareText(a.sort, b.sort) || compareText(a.id, b.id));
      return data.of(tenantId).values()
        .filter((row) => row.group === collection && where.every(([field, value]) => row.fields[field] === value))
        .map((row) => ({ ...row, sort: orderBy === undefined ? '' : (row.fields[orderBy] ?? '') }))
        .filter((row) => after === undefined || compare(row, after) > 0)
        .sort(compare)
        .slice(0, fetch);
    },
    groups: (tenantId, beginning = '') => data.of(tenantId).values().flatMap(({ group, value }) => (value.startsWith(beginning) ? [group] : [])),
    clear: (tenantId) => data.of(tenantId).clear(),
  };
}

interface Stream {
  last: number;
  firstRetained: number;
  events: EventRow[];
}

export interface MemoryEvents extends EventBackend, ChangeSource, Held {}

export function memoryEvents(clock: Clock): MemoryEvents {
  const data = new Partitions(() => new Map<string, Stream>());
  /** Streams that grew since the feed last looked. The feed of this store is the only one that looks. */
  const fresh = new Map<string, Change>();
  return {
    async append(tenantId, stream, events, expected) {
      const streams = data.of(tenantId);
      const target = streams.get(stream) ?? { last: 0, firstRetained: 1, events: [] };
      if (expected !== undefined && expected !== target.last) throw conflict('the stream does not end at the expected sequence');
      const recordedAt = clock.now();
      for (const { type, data: body } of events) target.events.push({ sequence: (target.last += 1), type, data: body, recordedAt });
      streams.set(stream, target);
      // To the end, where the next look finds it last: so looks get through, however much is appended.
      fresh.delete(JSON.stringify([tenantId, stream]));
      fresh.set(JSON.stringify([tenantId, stream]), { tenantId, stream, sequence: target.last });
      return target.last;
    },
    async read(tenantId, stream, after, limit) {
      const events = (data.of(tenantId).get(stream)?.events ?? []).filter((event) => event.sequence > after);
      return events.slice(0, limit);
    },
    async bounds(tenantId, stream) {
      const { last, firstRetained } = data.of(tenantId).get(stream) ?? { last: 0, firstRetained: 1 };
      return { last, firstRetained };
    },
    async trim(tenantId, stream, before) {
      const target = data.of(tenantId).get(stream);
      if (!target) return 0;
      const kept = target.events.filter((event) => event.sequence >= before);
      const removed = target.events.length - kept.length;
      target.events = kept;
      target.firstRetained = Math.max(target.firstRetained, Math.min(before, target.last + 1));
      return removed;
    },
    groups: (tenantId, beginning) => [...data.of(tenantId)].flatMap(([stream, { events }]) => (beginning === undefined || events.some((event) => event.data.startsWith(beginning)) ? [stream] : [])),
    clear: (tenantId) => data.of(tenantId).clear(),
    // The only process that can append is this one, and the feed wakes itself for that.
    start() {},
    notifies: () => false,
    interval: () => undefined,
    async look(cursor, streams, prefixes) {
      const heads = streams.flatMap((key) => fresh.get(JSON.stringify(key)) ?? []);
      if (cursor === undefined) fresh.clear();
      const seen: Change[] = [];
      for (const [id, change] of fresh) {
        if (seen.length === LOOK_PAGE) break;
        seen.push(change);
        fresh.delete(id);
      }
      const grown = seen.filter(({ stream }) => prefixes.some((prefix) => stream.startsWith(prefix)));
      return { cursor: '', heads, grown, more: fresh.size > 0, resync: false };
    },
  };
}

export function memoryBlobs(clock: Clock): BlobBackend & Held {
  const data = new Partitions(() => new Table<{ readonly row: BlobRow; readonly bytes: Uint8Array }>());
  return {
    async put(tenantId, blob, bytes) {
      const row = { ...blob, createdAt: clock.now() };
      data.of(tenantId).set([blob.key], { row, bytes });
      return row;
    },
    async get(tenantId, key) {
      return data.of(tenantId).get(key);
    },
    async delete(tenantId, key) {
      return data.of(tenantId).delete(key);
    },
    async list(tenantId, range, beginning) {
      const begins = ({ bytes }: { readonly bytes: Uint8Array }): boolean => beginning === undefined || (bytes.byteLength >= beginning.byteLength && beginning.every((byte, at) => bytes[at] === byte));
      return selectRange(data.of(tenantId).values().filter(begins).map(({ row }) => row), (row) => row.key, range);
    },
    groups: () => [],
    clear: (tenantId) => data.of(tenantId).clear(),
  };
}
