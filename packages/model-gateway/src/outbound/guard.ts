/**
 * The one place every outbound request of this package goes through. The destinations are origins
 * that the operator configured; a request to any other place, over an unexpected scheme, or that is
 * answered with a redirect is refused. Time and size are bounded, whatever the other side does.
 */
import { ErrorCodes, type SecretValue } from '@ameen/kernel';
import { fail, objectOf, type Wait } from '../common.js';

export interface FetchInit {
  readonly method: 'GET' | 'POST' | 'PUT';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly redirect: 'manual';
  readonly signal: AbortSignal;
}

/** The runtime's `fetch`, or a test's stand-in for the network. */
export type Fetcher = (url: string, init: FetchInit) => Promise<Response>;

/** Somewhere requests may go: scheme, host and port, nothing wider. */
export interface Destination {
  readonly url: string;
  /** Plain http is refused unless the operator says so for this destination, as for a server on the same machine. */
  readonly allowHttp?: boolean;
  /** Addresses that hand out machine credentials. Only a secret store's own sign-in may use them. */
  readonly allowMetadata?: boolean;
}

export interface OutboundRequest {
  readonly url: string;
  readonly method?: FetchInit['method'];
  readonly headers?: Readonly<Record<string, string>>;
  /** Headers that carry a credential. Revealed here and nowhere else. */
  readonly credentials?: Readonly<Record<string, SecretValue>>;
  readonly body?: string;
  /** The longest the whole exchange may take, the body included. */
  readonly timeoutMs: number;
  /** The longest silence between two parts of the body. */
  readonly idleMs?: number;
  readonly maxResponseBytes: number;
  readonly signal?: AbortSignal;
}

export interface OutboundReply {
  readonly status: number;
  header(name: string): string | undefined;
  /** The body in parts. Reading it to the end, or `close`, ends the exchange. */
  chunks(): AsyncIterable<Uint8Array>;
  text(): Promise<string>;
  close(): void;
}

export interface Outbound {
  send(request: OutboundRequest): Promise<OutboundReply>;
}

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata', '[fd00:ec2::254]', '[fd00:ec2::23]']);
const isMetadata = (hostname: string): boolean => METADATA_HOSTS.has(hostname) || /^169\.254\./.test(hostname) || /^\[(fe[89ab]|::ffff:a9fe)/.test(hostname);

/** Why an address may not be a destination, or `undefined`. */
export function destinationProblem(destination: Destination): string | undefined {
  const url = URL.canParse(destination.url) ? new URL(destination.url) : undefined;
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.hostname === '') return 'must be an https URL';
  if (/[\s?#@]/.test(destination.url)) return 'must have no user, password, query or fragment';
  if (url.protocol === 'http:' && !destination.allowHttp) return 'must use https unless plain http is allowed for it';
  if (isMetadata(url.hostname.replace(/\.$/, '')) && !destination.allowMetadata) return 'must not be the address of a machine metadata service';
  return undefined;
}

export function originsOf(destinations: readonly Destination[]): ReadonlySet<string> {
  return new Set(
    destinations.map((destination) => {
      const problem = destinationProblem(destination);
      if (problem) throw fail(ErrorCodes.VALIDATION_FAILED, 'destination_invalid', { problem });
      return new URL(destination.url).origin;
    }),
  );
}

function checkUrl(origins: ReadonlySet<string>, text: string): void {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || url.username !== '' || url.password !== '' || url.hash !== '' || !origins.has(url.origin)) throw fail(ErrorCodes.FORBIDDEN, 'destination_refused');
}

/** The runtime repeats a bad header value in its own error, so a credential is checked before it gets there. */
function credentialHeaders(credentials: Readonly<Record<string, SecretValue>>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, secret] of Object.entries(credentials)) {
    const value = secret.reveal();
    if (!/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value)) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_malformed');
    headers[name] = value;
  }
  return headers;
}

/** One exchange: its abort signal, its timers, and the first reason for which it ended early. */
class Exchange {
  readonly #controller = new AbortController();
  readonly #timers = new AbortController();
  readonly #wait: Wait;
  readonly #ended: Promise<never>;
  #end!: (error: Error) => void;

  constructor(wait: Wait, timeoutMs: number, outer: AbortSignal | undefined) {
    this.#wait = wait;
    this.#ended = new Promise<never>((_resolve, reject) => {
      this.#end = reject;
    });
    this.#ended.catch(() => undefined);
    if (outer?.aborted) this.stop('aborted');
    outer?.addEventListener('abort', () => this.stop('aborted'), { once: true, signal: this.#timers.signal });
    this.#after(timeoutMs, this.#timers.signal, 'timeout');
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  #after(ms: number, signal: AbortSignal, reason: 'timeout' | 'stalled'): void {
    void this.#wait(ms, signal).then(() => {
      if (!signal.aborted) this.stop(reason);
    });
  }

  stop(reason: 'aborted' | 'timeout' | 'stalled'): void {
    this.#end(fail(ErrorCodes.TIMEOUT, reason));
    this.close();
  }

  /** Waits for a step, no longer than the exchange lasts, and for a body part no longer than `idleMs`. */
  async step<T>(task: Promise<T>, idleMs?: number): Promise<T> {
    task.catch(() => undefined);
    const idle = new AbortController();
    if (idleMs !== undefined) this.#after(idleMs, idle.signal, 'stalled');
    try {
      return await Promise.race([task, this.#ended]);
    } finally {
      idle.abort();
    }
  }

  close(): void {
    this.#timers.abort();
    this.#controller.abort();
  }
}

/** What the runtime reports when no connection came about, so that no byte of the request left. */
const NEVER_CONNECTED: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Several addresses may have been tried: then each of them has to have failed this way. */
function neverConnected(error: unknown, depth = 0): boolean {
  const { code, cause, errors } = objectOf(error);
  if (depth > 3) return false;
  if (Array.isArray(errors) && errors.length > 0) return errors.every((one) => neverConnected(one, depth + 1));
  return typeof code === 'string' ? NEVER_CONNECTED.has(code) : cause !== undefined && neverConnected(cause, depth + 1);
}

/** `sent: false` says that the other side cannot have seen the request. Without it, that is not known. Once it `answered`, it has. */
const network = (error: unknown, answered = false): Error =>
  error instanceof Error && error.name === 'PlatformError' ? error : fail(ErrorCodes.UNAVAILABLE, 'network_failure', { transient: true, ...(!answered && neverConnected(error) ? { sent: false } : {}) });

async function* bodyOf(exchange: Exchange, response: Response, request: OutboundRequest): AsyncGenerator<Uint8Array, void, undefined> {
  const reader = response.body?.getReader();
  let size = 0;
  try {
    while (reader) {
      const { done, value } = await exchange.step(reader.read(), request.idleMs);
      if (done) break;
      size += value.byteLength;
      if (size > request.maxResponseBytes) throw fail(ErrorCodes.UNAVAILABLE, 'response_too_large');
      yield value;
    }
  } catch (error) {
    throw network(error, true);
  } finally {
    reader?.cancel().catch(() => undefined);
    exchange.close();
  }
}

function replyOf(exchange: Exchange, response: Response, request: OutboundRequest): OutboundReply {
  const chunks = (): AsyncGenerator<Uint8Array, void, undefined> => bodyOf(exchange, response, request);
  return {
    status: response.status,
    header: (name) => response.headers.get(name) ?? undefined,
    chunks,
    async text() {
      const parts: Uint8Array[] = [];
      for await (const part of chunks()) parts.push(part);
      return Buffer.concat(parts).toString('utf8');
    },
    close() {
      response.body?.cancel().catch(() => undefined);
      exchange.close();
    },
  };
}

export interface OutboundOptions {
  /** Without one nothing can be sent. */
  readonly fetcher: Fetcher | undefined;
  readonly destinations: readonly Destination[];
  readonly wait: Wait;
}

export function createOutbound(options: OutboundOptions): Outbound {
  const origins = originsOf(options.destinations);
  const { fetcher, wait } = options;
  return {
    async send(request) {
      checkUrl(origins, request.url);
      if (!fetcher) throw fail(ErrorCodes.UNAVAILABLE, 'no_fetcher');
      const headers = { ...request.headers, ...credentialHeaders(request.credentials ?? {}) };
      const exchange = new Exchange(wait, request.timeoutMs, request.signal);
      try {
        const init: FetchInit = { method: request.method ?? 'GET', headers, redirect: 'manual', signal: exchange.signal, ...(request.body === undefined ? {} : { body: request.body }) };
        // An aborted exchange sends nothing: `step` rejects, but the call below would already have been made.
        if (exchange.signal.aborted) throw fail(ErrorCodes.TIMEOUT, 'aborted', { sent: false });
        const response = await exchange.step(fetcher(request.url, init));
        if (response.status < 200 || (response.status >= 300 && response.status < 400) || response.redirected) {
          response.body?.cancel().catch(() => undefined);
          throw fail(ErrorCodes.UNAVAILABLE, 'redirect_refused');
        }
        return replyOf(exchange, response, request);
      } catch (error) {
        exchange.close();
        throw network(error);
      }
    },
  };
}
