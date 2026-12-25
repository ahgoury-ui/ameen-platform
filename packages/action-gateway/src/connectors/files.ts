/**
 * Table files as read-only connectors: CSV here, and spreadsheets through a reader that is passed
 * in. A connector names one file below the directory the operator set for the tenant; no path ever
 * comes from an argument, and a file that leads out of that directory is refused. Reads are
 * bounded in bytes and rows. A call names a declared view, which filters rows by equality.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { ErrorCodes, isPlatformError, tenantIdOf, type ConnectorCall, type ConnectorDef, type JsonValue, type TenantScope } from '@ameen/kernel';
import { fail, invalid, iso, isRecord, own } from '../common.js';
import { getAt, parsePointer } from '../pointer.js';
import { parseCsv } from './csv.js';
import type { PreparedCall, PreparingConnectorAdapter } from './types.js';

export interface FileAccess {
  /** The path with every link followed. Rejects when nothing is there. */
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ readonly size: number; readonly isFile: boolean }>;
  read(path: string): Promise<Uint8Array>;
}

/** Rows of cells of one sheet of a file, the header row first. `sheet` is absent for formats that have one table. */
export type SheetReader = (bytes: Uint8Array, sheet: string | undefined, maxRows: number) => Promise<string[][]>;

export interface FilesOptions {
  readonly kind: string;
  /** File endings this connector reads, in lower case with the dot. */
  readonly extensions: readonly string[];
  /** The operator's directory. A tenant's files are in the directory named after the tenant below it. */
  readonly root: string;
  readonly reader: SheetReader;
  readonly access?: FileAccess;
  readonly maxBytes: number;
  readonly maxRows: number;
  readonly clock: { now(): number };
}

export const nodeFileAccess: FileAccess = Object.freeze({
  realpath: (path: string) => realpath(path),
  stat: async (path: string) => {
    const found = await stat(path);
    return { size: found.size, isFile: found.isFile() };
  },
  read: async (path: string) => new Uint8Array(await readFile(path)),
});

export const csvReader: SheetReader = async (bytes, _sheet, maxRows) => parseCsv(new TextDecoder('utf-8').decode(bytes), maxRows);

/** A relative name of up to eight parts, each starting with a letter or a digit: no `..`, no hidden file, no drive, no root. */
const LOCATION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){0,7}$/;
const COLUMN = /^[^\u0000-\u001f]{1,128}$/;

interface View {
  readonly sheet?: string;
  readonly where: readonly (readonly [column: string, from: readonly string[]])[];
  readonly columns?: readonly string[];
  readonly maxRows: number;
}

function readView(connector: ConnectorDef, name: string, maxRows: number): View {
  const declared = own(own(connector.settings, 'views'), name);
  if (!isRecord(declared)) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
  const { sheet, where = {}, columns, maxRows: rows = maxRows } = declared;
  const fits = (sheet === undefined || (typeof sheet === 'string' && COLUMN.test(sheet))) && isRecord(where) && (columns === undefined || (Array.isArray(columns) && columns.every((column) => typeof column === 'string' && COLUMN.test(column))));
  if (!fits || typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > maxRows) throw fail(ErrorCodes.BINDING_MISSING, 'view_invalid');
  try {
    const filters = Object.entries(where).map(([column, pointer]) => [column, parsePointer(pointer)] as const);
    return { where: filters, maxRows: rows, ...(sheet === undefined ? {} : { sheet: sheet as string }), ...(columns === undefined ? {} : { columns: columns as string[] }) };
  } catch {
    throw fail(ErrorCodes.BINDING_MISSING, 'view_invalid');
  }
}

/** What each filter compares with. A filter without a value refuses: it must never widen to all rows. */
function filterValues(view: View, call: ConnectorCall): readonly (readonly [string, string])[] {
  return view.where.map(([column, from]) => {
    const value = getAt(call.params, from);
    if (value === undefined || value === null || typeof value === 'object') throw invalid('filter_value_missing');
    return [column, String(value)] as const;
  });
}

function select(table: string[][], view: View, filters: readonly (readonly [string, string])[]): JsonValue {
  const [header = [], ...body] = table;
  const names = header.map((name) => name.trim());
  const index = (column: string): number => names.indexOf(column);
  if (filters.some(([column]) => index(column) < 0)) throw fail(ErrorCodes.BINDING_MISSING, 'view_column_missing');
  const kept = view.columns ?? names;
  const rows: JsonValue[] = [];
  let truncated = false;
  for (const cells of body) {
    if (!filters.every(([column, value]) => (cells[index(column)] ?? '') === value)) continue;
    if (rows.length >= view.maxRows) {
      truncated = true;
      break;
    }
    rows.push(Object.fromEntries(kept.filter((name) => name !== '' && name !== '__proto__' && index(name) >= 0).map((name) => [name, cells[index(name)] ?? ''])));
  }
  return { rows, truncated };
}

export function createFilesAdapter(options: FilesOptions): PreparingConnectorAdapter {
  const access = options.access ?? nodeFileAccess;

  /** The file of a connector, proved to be a file inside the tenant's own directory. */
  async function locate(scope: TenantScope, connector: ConnectorDef): Promise<string> {
    const location = connector.location;
    if (!LOCATION.test(location) || !options.extensions.some((ending) => location.toLowerCase().endsWith(ending))) throw fail(ErrorCodes.BINDING_MISSING, 'file_location_invalid');
    try {
      const base = await access.realpath(join(options.root, tenantIdOf(scope)));
      const path = await access.realpath(join(base, ...location.split('/')));
      // A link inside the directory may point anywhere; where it leads is what counts.
      if (!path.startsWith(base + sep)) throw fail(ErrorCodes.FORBIDDEN, 'file_outside_directory');
      const found = await access.stat(path);
      if (!found.isFile) throw fail(ErrorCodes.BINDING_MISSING, 'file_missing');
      if (found.size > options.maxBytes) throw fail(ErrorCodes.UNAVAILABLE, 'file_too_large');
      return path;
    } catch (error) {
      throw isPlatformError(error) ? error : fail(ErrorCodes.BINDING_MISSING, 'file_missing');
    }
  }

  async function prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> {
    if (call.access !== 'read') throw fail(ErrorCodes.FORBIDDEN, 'connector_read_only');
    const view = readView(connector, call.operation, options.maxRows);
    const filters = filterValues(view, call);
    const path = await locate(scope, connector);
    return {
      async send() {
        let table: string[][];
        try {
          const bytes = await access.read(path);
          if (bytes.byteLength > options.maxBytes) throw fail(ErrorCodes.UNAVAILABLE, 'file_too_large');
          // Every row may be needed to find the ones that match; the bound is on the file's size and on what is returned.
          table = await options.reader(bytes, view.sheet, Number.MAX_SAFE_INTEGER);
        } catch (error) {
          throw isPlatformError(error) ? error : fail(ErrorCodes.UNAVAILABLE, 'file_unreadable');
        }
        const data = select(table, view, filters) as { rows: JsonValue; truncated: boolean };
        return { data, truncated: data.truncated };
      },
    };
  }

  return {
    kind: options.kind,
    supportsWrite: false,
    prepare,
    invoke: async (scope, connector, call) => (await prepare(scope, connector, call)).send(call.signal),
    async discover(_scope, connector) {
      const views = own(connector.settings, 'views');
      return Object.keys(isRecord(views) ? views : {}).map((name) => ({ name, access: 'read' as const, inputs: [], outputs: [] }));
    },
    async health(scope, connector) {
      const started = options.clock.now();
      const ok = await locate(scope, connector).then(() => true, () => false);
      return { ok, latencyMs: Math.max(0, options.clock.now() - started), checkedAt: iso(options.clock.now()) };
    },
  };
}
