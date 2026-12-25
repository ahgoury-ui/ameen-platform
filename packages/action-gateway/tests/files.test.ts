/**
 * The file connectors: comma-separated text, and workbooks through a reader that is passed in.
 * A tenant's files are in the tenant's own directory below the operator's; a view names what a
 * call may read and by what it is filtered. Files are read, never written.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tenantScope, type ActionBinding, type ConnectorCall, type ConnectorDef, type JsonObject, type JsonValue } from '@ameen/kernel';
import { parseCsv } from '../src/connectors/csv.js';
import { createFilesAdapter, csvReader, type FileAccess } from '../src/index.js';
import { HOTEL, LOOKUP, SHOP, bench } from './fakes.js';

test('comma-separated text is read as RFC 4180 describes it', () => {
  const text = '\ufeffid,name,note\r\n1,"Lee, Pat","said ""hi"""\n2,"two\nlines",\r\n\r\n3,plain,"a,b"';
  assert.deepEqual(parseCsv(text, 100), [['id', 'name', 'note'], ['1', 'Lee, Pat', 'said "hi"'], ['2', 'two\nlines', ''], ['3', 'plain', 'a,b']]);
  assert.deepEqual(parseCsv(text, 2), [['id', 'name', 'note'], ['1', 'Lee, Pat', 'said "hi"']]);
  assert.deepEqual(parseCsv('', 10), []);
  assert.deepEqual(parseCsv('a,b\n', 10), [['a', 'b']]);
});

const ROOT = join('data-root');
const CSV = 'order,customer,total,card\no-1,cust-7,120.00,4111111111111111\no-2,cust-8,15.00,5500000000000004\no-3,cust-7,7.50,4111111111111111\n';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function memory(files: Record<string, string>, links: Record<string, string> = {}): FileAccess & { reads: string[] } {
  const reads: string[] = [];
  const directories = new Set<string>();
  for (const path of [...Object.keys(files), ...Object.keys(links)]) {
    const parts = path.split(/[\\/]/);
    for (let length = 1; length < parts.length; length += 1) directories.add(join(...(parts.slice(0, length) as [string, ...string[]])));
  }
  return {
    reads,
    realpath: async (path) => {
      if (links[path] !== undefined) return links[path] as string;
      if (files[path] === undefined && !directories.has(path)) throw new Error('ENOENT');
      return path;
    },
    stat: async (path) => ({ size: (files[path] ?? '').length, isFile: files[path] !== undefined }),
    read: async (path) => (reads.push(path), bytes(files[path] ?? '')),
  };
}

const VIEWS = { mine: { where: { customer: '/customerId' }, columns: ['order', 'total'] }, all: { maxRows: 2 }, sheet: { sheet: 'Orders 2026', where: { customer: '/customerId' } } };
const connector = (more: Partial<ConnectorDef> = {}): ConnectorDef => ({ id: 'orders-file', kind: 'csv', displayName: 'Orders export', region: 'local', location: 'exports/orders.csv', readOnly: true, enabled: true, settings: { views: VIEWS }, ...more });
const call = (operation: string, params: JsonObject = {}, more: Partial<ConnectorCall> = {}): ConnectorCall => ({ operation, access: 'read', params, idempotencyKey: 'k', timeoutMs: 1000, ...more });
const FILES = { [join(ROOT, SHOP, 'exports', 'orders.csv')]: CSV, [join(ROOT, HOTEL, 'exports', 'orders.csv')]: 'order,customer\nh-1,guest-1\n', [join(ROOT, SHOP, 'exports', 'notes.txt')]: 'x' };
const adapterOf = (access: FileAccess, more: Partial<Parameters<typeof createFilesAdapter>[0]> = {}): ReturnType<typeof createFilesAdapter> => createFilesAdapter({ kind: 'csv', extensions: ['.csv'], root: ROOT, reader: csvReader, access, maxBytes: 10_000, maxRows: 100, clock: { now: () => 0 }, ...more });

test('a view returns the rows that match its filter and the columns it names, from the tenant\'s own file', async () => {
  const access = memory(FILES);
  const adapter = adapterOf(access);
  const mine = await adapter.invoke(tenantScope(SHOP), connector(), call('mine', { customerId: 'cust-7' }));
  assert.deepEqual(mine.data, { rows: [{ order: 'o-1', total: '120.00' }, { order: 'o-3', total: '7.50' }], truncated: false });
  assert.deepEqual(access.reads, [join(ROOT, SHOP, 'exports', 'orders.csv')]);

  const all = await adapter.invoke(tenantScope(SHOP), connector(), call('all'));
  assert.deepEqual([(all.data as { rows: JsonValue[] }).rows.length, all.truncated], [2, true]);
  // The same location for another tenant is another file.
  const other = await adapter.invoke(tenantScope(HOTEL), connector(), call('all'));
  assert.deepEqual(other.data, { rows: [{ order: 'h-1', customer: 'guest-1' }], truncated: false });
  assert.deepEqual([adapter.kind, adapter.supportsWrite], ['csv', false]);
  assert.deepEqual((await adapter.discover(tenantScope(SHOP), connector())).map((operation) => [operation.name, operation.access]), [['mine', 'read'], ['all', 'read'], ['sheet', 'read']]);
  assert.equal((await adapter.health(tenantScope(SHOP), connector())).ok, true);
  assert.equal((await adapter.health(tenantScope(SHOP), connector({ location: 'exports/none.csv' }))).ok, false);
});

test('a filter without a value refuses: it never widens to every row', async () => {
  const adapter = adapterOf(memory(FILES));
  for (const params of [{}, { customerId: null }, { customerId: { $ne: 'x' } }, { customerId: ['cust-7'] }]) await assert.rejects(adapter.invoke(tenantScope(SHOP), connector(), call('mine', params as JsonObject)), { code: 'validation_failed' }, JSON.stringify(params));
  await assert.rejects(adapter.invoke(tenantScope(SHOP), connector(), call('unknown')), { code: 'binding_missing' });
  await assert.rejects(adapter.invoke(tenantScope(SHOP), connector({ settings: { views: { v: { where: { nosuch: '/customerId' } } } } }), call('v', { customerId: 'cust-7' })), { code: 'binding_missing' });
  await assert.rejects(adapter.invoke(tenantScope(SHOP), connector({ settings: { views: { v: { where: { customer: 'customerId' } } } } }), call('v', { customerId: 'cust-7' })), { code: 'binding_missing' });
});

test('a location cannot leave the tenant\'s directory: not by its text, and not through a link', async () => {
  const outside = join(ROOT, HOTEL, 'exports', 'orders.csv');
  const access = memory(FILES, { [join(ROOT, SHOP, 'exports', 'link.csv')]: outside, [join(ROOT, SHOP, 'linked')]: join(ROOT, HOTEL) });
  const adapter = adapterOf(access);
  for (const location of ['../demo-hotel/exports/orders.csv', 'exports/../../demo-hotel/exports/orders.csv', '/etc/passwd.csv', 'C:/data/orders.csv', 'C:\\data\\orders.csv', '\\\\host\\share\\orders.csv', '.hidden/orders.csv', 'exports/orders.csv/', 'exports//orders.csv', 'exports/notes.txt', 'exports/orders.csv\u0000.txt', 'exports/missing.csv', 'exports']) {
    await assert.rejects(adapter.invoke(tenantScope(SHOP), connector({ location }), call('all')), { code: 'binding_missing' }, location);
  }
  await assert.rejects(adapter.invoke(tenantScope(SHOP), connector({ location: 'exports/link.csv' }), call('all')), { code: 'forbidden' }, 'a link that points outside');
  assert.deepEqual(access.reads, [], 'nothing was read');
  // A tenant that has no directory has no files.
  await assert.rejects(adapter.invoke(tenantScope('demo-clinic'), connector(), call('all')), { code: 'binding_missing' });
});

test('files are not written, and a file over the bound is not read', async () => {
  const access = memory(FILES);
  const adapter = adapterOf(access);
  await assert.rejects(adapter.invoke(tenantScope(SHOP), connector({ readOnly: false }), call('all', {}, { access: 'write' })), { code: 'forbidden' });
  const small = adapterOf(access, { maxBytes: 20 });
  await assert.rejects(small.invoke(tenantScope(SHOP), connector(), call('all')), { code: 'unavailable' });
  assert.deepEqual(access.reads, []);
});

test('a workbook is read through the reader that is passed in, with the sheet the view names', async () => {
  const asked: (string | undefined)[] = [];
  const path = join(ROOT, SHOP, 'exports', 'orders.xlsx');
  const adapter = adapterOf(memory({ [path]: 'not really a workbook' }), { kind: 'excel', extensions: ['.xlsx'], reader: async (_bytes, sheet) => (asked.push(sheet), parseCsv(CSV, 1000)) });
  const result = await adapter.invoke(tenantScope(SHOP), connector({ kind: 'excel', location: 'exports/orders.xlsx' }), call('sheet', { customerId: 'cust-8' }));
  assert.deepEqual(result.data, { rows: [{ order: 'o-2', customer: 'cust-8', total: '15.00', card: '5500000000000004' }], truncated: false });
  assert.deepEqual(asked, ['Orders 2026']);
  // What a reader throws is not passed on.
  const broken = adapterOf(memory({ [path]: 'x' }), { kind: 'excel', extensions: ['.xlsx'], reader: async () => Promise.reject(new Error('bad zip at cell with 4111111111111111')) });
  const error = await broken.invoke(tenantScope(SHOP), connector({ kind: 'excel', location: 'exports/orders.xlsx' }), call('all')).catch((caught: unknown) => caught);
  assert.equal((error as { code?: string }).code, 'unavailable');
  assert.equal(String(error).includes('4111'), false);
});

test('through the gateway and the real file system: a read of a file in the tenant\'s directory, masked like any result', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ameen-action-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  mkdirSync(join(root, SHOP, 'exports'), { recursive: true });
  mkdirSync(join(root, HOTEL), { recursive: true });
  writeFileSync(join(root, SHOP, 'exports', 'orders.csv'), CSV);
  const made = bench({ gateway: { connectors: { filesRoot: root } } });
  made.packs.actions.set(LOOKUP.id, { ...LOOKUP, slots: [LOOKUP.slots[1] as (typeof LOOKUP.slots)[number]], resultMasking: [{ path: '/rows/*/card', strategy: 'partial' }] });
  const binding: ActionBinding = { actionId: LOOKUP.id, version: '1', source: 'tenant', target: { kind: 'connector', ref: 'orders-file', operation: 'full' }, argumentMapping: [], resultMapping: [], approval: { state: 'pending' }, secrets: {} };
  for (const tenantId of [SHOP, HOTEL]) {
    await made.installConnector(connector({ settings: { views: { full: { where: { customer: '/customerId' } } } } }), tenantId);
    await made.installBinding(binding, tenantId);
  }

  const outcome = await made.request({ args: {} });
  assert.deepEqual((outcome as { result: JsonValue }).result, { rows: [{ order: 'o-1', customer: 'cust-7', total: '120.00', card: '****1111' }, { order: 'o-3', customer: 'cust-7', total: '7.50', card: '****1111' }], truncated: false });
  assert.equal(((made.ledger.receipt(outcome.receiptId) as unknown as JsonObject)['execution'] as JsonObject)['target'], 'csv:orders-file/full');
  // The other tenant has a directory but no such file there.
  const other = await made.request({ args: {} }, HOTEL);
  assert.equal(other.status === 'failed' && other.error.code, 'binding_missing');
});
