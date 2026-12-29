/** The way to the collector: OTLP over HTTP in its JSON form. Time and size are bounded, whatever the other side does, and a redirect is not followed: the credential is for one address. */
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type { Fetcher } from '@ameen/model-gateway';
import type { Signal } from './encode.js';
import type { Sent } from './outbox.js';

export interface CollectorOptions {
  /** The address the operator gave, to which the path of each signal is added. */
  readonly endpoint: string;
  readonly fetcher: Fetcher;
  /** The headers it asks for, read anew for each request, so that a new key is taken up. */
  readonly headers: () => Promise<Readonly<Record<string, string>>>;
  /** The collector did not accept the credential. */
  readonly onUnauthorised: () => void;
  readonly timeoutMs: number;
}

/** For these the specification of OTLP asks for another try; every other refusal would only come again. */
const AGAIN: readonly number[] = [408, 429, 502, 503, 504];
const MOST_BYTES = 65_536;
const REJECTED = { traces: 'rejectedSpans', metrics: 'rejectedDataPoints', logs: 'rejectedLogRecords' } as const;

export type Post = (signal: Signal, body: object, stop: AbortSignal) => Promise<Sent>;

export function createPost({ endpoint, fetcher, headers, onUnauthorised, timeoutMs }: CollectorOptions): Post {
  const base = endpoint.replace(/\/+$/, '');
  const exchange = async (signal: Signal, body: object, abort: AbortSignal): Promise<Sent> => {
    let own: Readonly<Record<string, string>>;
    try {
      own = await headers();
    } catch {
      return { how: 'again', reason: 'credential_unreadable' };
    }
    let response: Response;
    try {
      response = await fetcher(`${base}/v1/${signal}`, { method: 'POST', headers: { ...own, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: abort });
    } catch {
      return { how: 'again', reason: 'no_connection' };
    }
    if (response.status < 200 || response.status > 299) {
      // Nothing of what it says is read: it may repeat what was sent.
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) onUnauthorised();
      const reason = `status_${response.status}`;
      return AGAIN.includes(response.status) ? { how: 'again', reason, afterMs: waitOf(response.headers.get('retry-after')) } : { how: 'lost', reason };
    }
    return answerOf(signal, await textOf(response));
  };
  return async (signal, body, stop) => {
    const late = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The time holds also where the other side of the fetch does not listen to its signal.
    const over = new Promise<Sent>((resolve) => {
      const end = (reason: string): void => (late.abort(), resolve({ how: 'again', reason }));
      timer = setTimeout(() => end('timeout'), timeoutMs);
      stop.addEventListener('abort', () => end('stopping'), { once: true, signal: late.signal });
    });
    try {
      return await Promise.race([exchange(signal, body, late.signal).catch((): Sent => ({ how: 'again', reason: 'broken_answer' })), over]);
    } finally {
      clearTimeout(timer);
      late.abort();
    }
  };
}

/** Seconds, as collectors say it. A date is not read: the pause is then our own. */
const waitOf = (header: string | null): number => (header !== null && /^\d{1,5}$/.test(header.trim()) ? Number(header) * 1000 : 0);

/** The answer when it is short enough. */
async function textOf(response: Response): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += (chunk as Uint8Array).byteLength;
    if (size > MOST_BYTES) return undefined;
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Whatever answers with 200 and is no collector, such as the sign-in page of a proxy, has taken nothing. */
function answerOf(signal: Signal, text: string | undefined): Sent {
  if (text === undefined) return { how: 'lost', reason: 'not_a_collector' };
  if (text.trim() === '') return { how: 'sent', refused: 0 };
  try {
    const answer = JSON.parse(text) as unknown;
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new Error('no object');
    const refused = Number((answer as { partialSuccess?: Record<string, unknown> }).partialSuccess?.[REJECTED[signal]] ?? 0);
    return { how: 'sent', refused: Number.isSafeInteger(refused) && refused > 0 ? refused : 0 };
  } catch {
    return { how: 'lost', reason: 'not_a_collector' };
  }
}

const NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const VALUE = /^[\x20-\x7e]{1,8192}$/;
/** What the request itself says. */
const OURS: readonly string[] = ['content-type', 'content-length', 'content-encoding', 'transfer-encoding', 'accept', 'host', 'connection', 'cookie'];

/** Headers as OpenTelemetry writes them in OTEL_EXPORTER_OTLP_HEADERS: `name=value,name=value`, with values percent-encoded. What is wrong is said without the value. */
export function parseHeaders(text: string): Readonly<Record<string, string>> {
  const wrong = (): never => {
    throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'the secret of TELEMETRY_HEADERS_REF is not of the form name=value,name=value');
  };
  const found: Record<string, string> = {};
  for (const pair of text.trim().split(',')) {
    const at = pair.indexOf('=');
    const name = pair.slice(0, Math.max(0, at)).trim().toLowerCase();
    let value = '';
    try {
      value = decodeURIComponent(pair.slice(at + 1).trim());
    } catch {
      wrong();
    }
    if (!NAME.test(name) || !VALUE.test(value) || OURS.includes(name) || Object.hasOwn(found, name)) wrong();
    found[name] = value;
  }
  return found;
}
