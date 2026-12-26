/**
 * Builds the HTTP request of a REST connector call from the connector's declared operation and
 * the call's parameters. Where a value goes decides how it is encoded, and no value can change
 * anything but its own place: the host comes from the connector alone, a path value fills one
 * segment, a query value one parameter, a header value one declared header.
 */
import { ErrorCodes, type ActionAccess, type ConnectorDef, type JsonObject, type JsonValue } from '@ameen/kernel';
import { fail, invalid, isRecord, own } from '../common.js';

export type RestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RestOperation {
  readonly name: string;
  readonly method: RestMethod;
  /** Segments of literal text and `{name}` placeholders, such as `/orders/{orderId}/refunds`. */
  readonly path: string;
  readonly access: ActionAccess;
  /** The request headers a call may set, in lower case. */
  readonly headers: readonly string[];
  /** The header that carries the idempotency key of a write. */
  readonly idempotencyHeader: string;
}

export interface RestRequest {
  readonly url: string;
  readonly method: RestMethod;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

const METHODS: readonly RestMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SEGMENT = /^(?:[A-Za-z0-9._~-]|\{[A-Za-z][A-Za-z0-9_]{0,63}\})+$/;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]{0,63})\}/g;
const HEADER_NAME = /^[a-z0-9-]{1,64}$/;
const HEADER_VALUE = /^[\x21-\x7e](?:[\x20-\x7e]{0,1022}[\x21-\x7e])?$/;
const QUERY_NAME = /^[A-Za-z0-9._~[\]-]{1,128}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Headers that say where a request goes, who sends it or how it is framed. No call sets them. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  'host', 'authorization', 'proxy-authorization', 'cookie', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'expect', 'accept',
]);
/** These and the pattern below name another sender or address: a connection approved before they were refused may still declare one. */
const REFUSED_SINCE: ReadonlySet<string> = new Set([
  'keep-alive', 'via', 'origin', 'referer', 'x-host', 'x-method', 'x-scheme', 'x-url-scheme', 'x-proto', 'x-real-ip', 'x-client-ip', 'true-client-ip', 'x-cluster-client-ip', 'front-end-https',
]);
/** What systems and the proxies before them take for another method, another address or another sender than the request has. */
const REWRITING_HEADERS = /^(?:x-)?http-method|method-override|^(?:x-)?forwarded|^x-(?:original|rewrite|remote|envoy|accel|authenticated|proxy)-|^(?:proxy|sec|cf|fastly)-|host-override$/;

const isDots = (segment: string): boolean => segment === '.' || segment === '..';

function checkPath(path: unknown): string {
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith('/')) throw invalid('operation_path_invalid');
  const segments = path.slice(1).split('/');
  if (path !== '/' && segments.some((segment) => !SEGMENT.test(segment) || isDots(segment))) throw invalid('operation_path_invalid');
  return path;
}

export const isHeaderName = (name: unknown): name is string => typeof name === 'string' && HEADER_NAME.test(name) && !RESERVED_HEADERS.has(name) && !REFUSED_SINCE.has(name) && !REWRITING_HEADERS.test(name);

/** Whether systems take a value of this name, in the query or at the top of the body, for the method of the request. */
export function setsMethod(name: string): boolean {
  const letters = name.toLowerCase().replace(/[^a-z]/g, '');
  return /^[_$]+method$/i.test(name) || /^x?httpmethod$|methodoverride$/.test(letters);
}

/**
 * The operations a connector declares, by name. `validation_failed` when the declaration cannot be
 * read. One that names a header which is refused since later is left out and told to `refused`: a
 * list that grows must not take the other operations of a connection in force with it.
 */
export function readOperations(connector: ConnectorDef, refused: (name: string) => void = () => undefined): ReadonlyMap<string, RestOperation> {
  const declared = own(connector.settings, 'operations');
  if (!isRecord(declared)) throw invalid('operations_invalid');
  const operations = new Map<string, RestOperation>();
  for (const [name, value] of Object.entries(declared)) {
    if (!isRecord(value) || Object.keys(value).some((key) => !['method', 'path', 'access', 'headers', 'idempotencyHeader'].includes(key))) throw invalid('operation_invalid');
    const method = value['method'] as RestMethod;
    const headers = value['headers'] ?? [];
    const idempotencyHeader = value['idempotencyHeader'] ?? 'idempotency-key';
    // What a method does to the system is assumed from the method; only a declaration can call a POST a read.
    const access = value['access'] ?? (method === 'GET' ? 'read' : 'write');
    if (!METHODS.includes(method) || (access !== 'read' && access !== 'write') || (method === 'GET' && access !== 'read')) throw invalid('operation_invalid');
    if (!Array.isArray(headers) || headers.length > 16 || ![...(headers as unknown[]), idempotencyHeader].every((header) => typeof header === 'string' && HEADER_NAME.test(header) && !RESERVED_HEADERS.has(header))) throw invalid('operation_invalid');
    const path = checkPath(value['path']);
    if (!headers.every(isHeaderName) || !isHeaderName(idempotencyHeader)) refused(name);
    else operations.set(name, { name, method, path, access, headers: headers as string[], idempotencyHeader });
  }
  return operations;
}

/** One value as text, for a place that takes exactly one. */
function scalar(value: unknown, reason: string): string {
  if (typeof value === 'string' && value.length <= 2048 && !CONTROL.test(value) && value.isWellFormed()) return value;
  if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') return String(value);
  throw invalid(reason);
}

function fillPath(template: string, values: Record<string, unknown>): string {
  const used = new Set<string>();
  const segments = template.split('/').map((segment) => {
    const filled = segment.replace(PLACEHOLDER, (_match, name: string) => {
      const text = Object.hasOwn(values, name) ? scalar(values[name], 'path_value_invalid') : '';
      if (text === '') throw invalid('path_value_missing');
      used.add(name);
      // Every character that has a meaning in a URL is escaped, so the value stays inside this one segment.
      return encodeURIComponent(text);
    });
    if (isDots(filled)) throw invalid('path_value_invalid');
    return filled;
  });
  if (Object.keys(values).some((name) => !used.has(name))) throw invalid('path_value_unknown');
  return segments.join('/');
}

function queryOf(values: Record<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (!QUERY_NAME.test(name) || setsMethod(name)) throw invalid('query_name_invalid');
    const items = Array.isArray(value) ? (value as unknown[]) : [value];
    if (items.length > 64) throw invalid('query_value_invalid');
    for (const item of items) query.append(name, scalar(item, 'query_value_invalid'));
  }
  return query.toString();
}

function section(params: JsonObject, name: string): Record<string, unknown> {
  const value = own(params, name) ?? {};
  if (!isRecord(value)) throw invalid('params_invalid');
  return value;
}

/** The address of the call: the connector's own origin and base path, then the filled path and the query. */
function urlOf(connector: ConnectorDef, operation: RestOperation, params: JsonObject): string {
  const base = URL.canParse(connector.location) ? new URL(connector.location) : undefined;
  if (!base || (base.protocol !== 'https:' && base.protocol !== 'http:') || base.username !== '' || base.password !== '' || base.search !== '' || base.hash !== '') throw fail(ErrorCodes.BINDING_MISSING, 'connector_location_invalid');
  const path = `${base.pathname.replace(/\/+$/, '')}${fillPath(operation.path, section(params, 'path'))}`;
  const query = queryOf(section(params, 'query'));
  const url = new URL(`${base.origin}${path}${query === '' ? '' : `?${query}`}`);
  // Read back what was built: had anything changed the host or the path, it shows here.
  if (url.origin !== base.origin || url.pathname !== path || url.username !== '' || url.hash !== '') throw invalid('url_changed');
  return url.href;
}

/** The request for one call. `validation_failed` when a parameter does not fit its place. */
export function buildRequest(connector: ConnectorDef, operation: RestOperation, params: JsonObject, idempotencyKey: string | undefined): RestRequest {
  if (!isRecord(params) || Object.keys(params).some((key) => !['path', 'query', 'headers', 'body'].includes(key))) throw invalid('params_invalid');
  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [name, value] of Object.entries(section(params, 'headers'))) {
    const header = name.toLowerCase();
    if (!operation.headers.includes(header)) throw invalid('header_not_declared');
    if (typeof value !== 'string' || !HEADER_VALUE.test(value)) throw invalid('header_value_invalid');
    headers[header] = value;
  }
  if (operation.access === 'write' && idempotencyKey !== undefined) headers[operation.idempotencyHeader] = idempotencyKey;
  const body = own(params, 'body') as JsonValue | undefined;
  if (body !== undefined && operation.method === 'GET') throw invalid('body_not_allowed');
  if (isRecord(body) && Object.keys(body).some(setsMethod)) throw invalid('body_name_invalid');
  if (body !== undefined) headers['content-type'] = 'application/json';
  return { url: urlOf(connector, operation, params), method: operation.method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
}
