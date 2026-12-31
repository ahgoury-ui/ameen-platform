/**
 * The one way out of this package to an address a tenant has a say in. Before anything is sent the
 * host is resolved, every address it resolves to is checked, and one checked address is pinned:
 * the connection goes to that address and to no other, so a second look-up cannot change where it
 * leads. Redirects are never followed. Time and size are bounded.
 *
 * Private, loopback, link-local and similar addresses, and plain http, are refused unless the
 * platform operator listed the exact origin when the gateway was built. No tenant setting, binding,
 * connector definition or argument can add to that list.
 */
import { ErrorCodes, isPlatformError, parseTenantId } from '@ameen/kernel';
import { fail, runtimeWait, type Wait } from '../common.js';
import { ipFamily, isPublicAddress } from './addresses.js';

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** Every address a host name stands for. */
export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

/**
 * Given each part of an answer as it comes, with the answer's content type. When it says yes the
 * rest is not waited for: for answers that arrive as a stream which need not end.
 */
export type Enough = (part: Uint8Array, contentType: string) => boolean;

export interface TransportRequest {
  readonly url: string;
  /** The only address the connection may go to. */
  readonly address: string;
  readonly family: 4 | 6;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Sent as they are, in place of `body`. */
  readonly bytes?: Uint8Array;
  readonly maxResponseBytes: number;
  readonly signal: AbortSignal;
  readonly enough?: Enough;
}

export interface TransportReply {
  readonly status: number;
  /** Names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** Sends one HTTP request to the pinned address and reads the answer. Follows no redirect. */
export type Transport = (request: TransportRequest) => Promise<TransportReply>;

/** An origin the operator permits although it is private or plain: `scheme://host:port`, optionally for some tenants only. */
export interface AllowEntry {
  readonly origin: string;
  readonly tenants?: readonly string[];
}

export interface OutboundOptions {
  /** Without one nothing can be sent. */
  readonly transport?: Transport;
  /** Without one only addresses written as numbers can be reached. */
  readonly resolver?: Resolver;
  readonly allow?: readonly AllowEntry[];
  readonly wait?: Wait;
}

/** A destination that was checked, with the address it is pinned to. */
export interface Pinned {
  readonly url: string;
  readonly scheme: string;
  readonly hostname: string;
  readonly port: number;
  readonly address: string;
  readonly family: 4 | 6;
}

export interface OutboundRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Sent as they are, in place of `body`. */
  readonly bytes?: Uint8Array;
  readonly maxResponseBytes: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly enough?: Enough;
}

export interface Outbound {
  /** Checks an http or https URL for a tenant. `forbidden` when it may not be reached. */
  check(tenantId: string, url: string): Promise<Pinned>;
  /** The same check for an address that is not a URL of the web, such as a database's. `plain`: the connection would not be encrypted. */
  checkHost(tenantId: string, scheme: string, hostname: string, port: number, plain: boolean): Promise<Pinned>;
  send(pinned: Pinned, request: OutboundRequest): Promise<TransportReply>;
}

const DEFAULT_PORTS: Readonly<Record<string, number>> = { http: 80, https: 443, postgres: 5432, postgresql: 5432, sqlserver: 1433 };
/** Names that never mean a public host, whatever they resolve to. */
const LOCAL_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/;
const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const HEADER_VALUE = /^[\x20-\x7e\t]*$/;

const refused = (reason: string): Error => fail(ErrorCodes.FORBIDDEN, reason);

/** A host as the URL standard reads it: lower case, numbers in their plain spelling, no brackets, no closing dot. */
function normalHost(hostname: string): string {
  const bracketed = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
  const text = `http://${bracketed}/`;
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || url.username !== '' || url.password !== '' || url.port !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') throw refused('host_invalid');
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function originKey(scheme: string, hostname: string, port: number): string {
  return `${scheme}://${hostname}:${port}`;
}

interface Allowed {
  readonly key: string;
  readonly tenants: readonly string[] | undefined;
}

function readAllow(entries: readonly AllowEntry[]): readonly Allowed[] {
  return entries.map((entry) => {
    const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#@]+?)(?::(\d{1,5}))?$/.exec(typeof entry.origin === 'string' ? entry.origin : '');
    const scheme = match?.[1] ?? '';
    const port = match?.[3] === undefined ? DEFAULT_PORTS[scheme] : Number(match[3]);
    if (!match || port === undefined || port < 1 || port > 65_535) throw fail(ErrorCodes.VALIDATION_FAILED, 'allow_entry_invalid');
    return { key: originKey(scheme, normalHost(match[2] as string), port), tenants: entry.tenants?.map((tenant) => parseTenantId(tenant)) };
  });
}

async function addressesOf(resolver: Resolver | undefined, hostname: string, permitted: boolean): Promise<readonly ResolvedAddress[]> {
  const family = ipFamily(hostname);
  if (family) return [{ address: hostname, family }];
  if (!permitted && (LOCAL_NAME.test(hostname) || !hostname.includes('.'))) throw refused('host_refused');
  if (!resolver) throw fail(ErrorCodes.UNAVAILABLE, 'no_resolver');
  let found: readonly ResolvedAddress[];
  try {
    found = await resolver(hostname);
  } catch {
    throw fail(ErrorCodes.UNAVAILABLE, 'host_unresolved');
  }
  if (!Array.isArray(found) || found.length === 0 || found.some((item) => typeof item?.address !== 'string' || ipFamily(item.address) !== item.family)) throw fail(ErrorCodes.UNAVAILABLE, 'host_unresolved');
  return found;
}

/** One request to the pinned address, bounded in time and size. A redirect is an answer that is refused, never a place to go. */
async function sendPinned(transport: Transport | undefined, wait: Wait, pinned: Pinned, request: OutboundRequest): Promise<TransportReply> {
  if (!transport) throw fail(ErrorCodes.UNAVAILABLE, 'no_transport');
  for (const [name, value] of Object.entries(request.headers)) {
    if (!HEADER_NAME.test(name) || typeof value !== 'string' || !HEADER_VALUE.test(value)) throw fail(ErrorCodes.VALIDATION_FAILED, 'header_invalid');
  }
  // Stopped before it began: nothing is sent, whatever the transport would do with a signal that already fired.
  if (request.signal?.aborted) throw fail(ErrorCodes.TIMEOUT, 'aborted');
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  request.signal?.addEventListener('abort', abort, { once: true });
  const timer = new AbortController();
  const timeout = wait(request.timeoutMs, timer.signal).then(() => {
    if (timer.signal.aborted) return new Promise<never>(() => undefined);
    abort();
    throw fail(ErrorCodes.TIMEOUT, 'timeout');
  });
  try {
    const { body, bytes, ...rest } = request;
    const sending = transport({ url: pinned.url, address: pinned.address, family: pinned.family, method: rest.method, headers: rest.headers, maxResponseBytes: rest.maxResponseBytes, signal: stop.signal, ...(body === undefined ? {} : { body }), ...(bytes === undefined ? {} : { bytes }), ...(rest.enough ? { enough: rest.enough } : {}) });
    sending.catch(() => undefined);
    const reply = await Promise.race([sending, timeout]);
    // Both refusals say which status came with them: the request was received, and its sender may need to know how it was answered.
    if (reply.status >= 300 && reply.status < 400) throw fail(ErrorCodes.UNAVAILABLE, 'redirect_refused', { status: reply.status });
    if (reply.body.byteLength > request.maxResponseBytes) throw fail(ErrorCodes.UNAVAILABLE, 'response_too_large', { status: reply.status });
    return reply;
  } catch (error) {
    if (isPlatformError(error)) throw error;
    throw fail(request.signal?.aborted ? ErrorCodes.TIMEOUT : ErrorCodes.UNAVAILABLE, request.signal?.aborted ? 'aborted' : 'network_failure');
  } finally {
    timer.abort();
    request.signal?.removeEventListener('abort', abort);
  }
}

export function createOutbound(options: OutboundOptions = {}): Outbound {
  const allowed = readAllow(options.allow ?? []);
  const wait = options.wait ?? runtimeWait;
  const { transport, resolver } = options;
  /** What `check` handed out. Nothing else is sent to: a destination cannot be made up by hand. */
  const checked = new WeakSet<Pinned>();

  async function pin(tenantId: string, scheme: string, rawHost: string, port: number, url: string, plain: boolean): Promise<Pinned> {
    const hostname = normalHost(rawHost);
    if (hostname === '' || !Number.isInteger(port) || port < 1 || port > 65_535) throw refused('host_invalid');
    const key = originKey(scheme, hostname, port);
    const permitted = allowed.some((entry) => entry.key === key && (entry.tenants === undefined || entry.tenants.includes(tenantId)));
    if (plain && !permitted) throw refused('plain_transport_refused');
    const addresses = await addressesOf(resolver, hostname, permitted);
    // Every address, not only the one that will be used: a name that also points inside is not a public name.
    if (!permitted && !addresses.every((item) => isPublicAddress(item.address))) throw refused('address_refused');
    const [first] = addresses as readonly [ResolvedAddress, ...ResolvedAddress[]];
    const pinned: Pinned = Object.freeze({ url, scheme, hostname, port, address: first.address, family: first.family });
    checked.add(pinned);
    return pinned;
  }

  return {
    async check(tenantId, text) {
      const url = typeof text === 'string' && text.length <= 4096 && URL.canParse(text) ? new URL(text) : undefined;
      if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '' || url.hostname === '') throw refused('url_refused');
      const scheme = url.protocol.slice(0, -1);
      const port = url.port === '' ? (DEFAULT_PORTS[scheme] as number) : Number(url.port);
      return pin(tenantId, scheme, url.hostname, port, url.href, scheme === 'http');
    },
    checkHost: (tenantId, scheme, hostname, port, plain) => pin(tenantId, scheme, hostname, port, originKey(scheme, hostname, port), plain),
    async send(pinned, request) {
      if (!checked.has(pinned)) throw refused('destination_not_checked');
      return sendPinned(transport, wait, pinned, request);
    },
  };
}
