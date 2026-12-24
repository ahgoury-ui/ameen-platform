/** Errors, time and small helpers shared by the parts of the model gateway. */
import {
  ErrorCodes,
  PlatformError,
  bindTenantContext,
  isPlatformError,
  platformScope,
  type ActorRef,
  type ErrorCode,
  type JsonObject,
  type PlatformScope,
} from '@ameen/kernel';

/** Resolves after the given time, or at once when the signal fires. Injected, so that tests use no real time. */
export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A timer of the runtime that does not keep the process alive and is cleared when it is no longer needed. */
export const runtimeWait: Wait = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    timer.unref();
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** Runs a platform-level call in no tenant's flow, whoever calls. Made once, where the gateway is put together. */
export type Outside = <T>(fn: (scope: PlatformScope) => Promise<T>) => Promise<T>;

export function createOutside(): Outside {
  const run = bindTenantContext((fn: (scope: PlatformScope) => Promise<unknown>) => fn(platformScope()));
  return (fn) => run(fn) as ReturnType<typeof fn>;
}

export const GATEWAY: ActorRef = Object.freeze({ kind: 'system', id: 'model-gateway' });
export const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * A failure with a reason that is one of this package's own words. Nothing a provider, a secret
 * store or the network said is ever put into an error: such a text can repeat the prompt or a key.
 */
export function fail(code: ErrorCode, reason: string, details: JsonObject = {}): PlatformError {
  return new PlatformError(code, `model gateway: ${reason}`, { details: { ...details, reason } });
}

export const invalid = (detail: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `model gateway: ${detail}`, { details: { reason: 'invalid_request' } });

/** The answer of a model that cannot be used. Another attempt can succeed. */
export const badOutput = (reason: string): PlatformError => fail(ErrorCodes.UNAVAILABLE, 'model_output_invalid', { problem: reason, transient: true, charged: true });

export function reasonOf(error: unknown): string {
  const reason = isPlatformError(error) ? error.details?.['reason'] : undefined;
  return typeof reason === 'string' ? reason : isPlatformError(error) ? error.code : 'internal';
}

export const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

export type Plain = Readonly<Record<string, unknown>>;

/** Lenient reading of a foreign JSON value: what is not there, or is of another type, is empty. */
export const objectOf = (value: unknown): Plain => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Plain) : {});
export const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
export const countOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined);

export const utf8Length = (text: string): number => Buffer.byteLength(text, 'utf8');

/** At most `maxBytes` of UTF-8, without cutting a character in two. */
export function capped(text: string, maxBytes: number): readonly [text: string, cut: boolean] {
  if (utf8Length(text) <= maxBytes) return [text, false];
  let end = maxBytes;
  const bytes = Buffer.from(text, 'utf8');
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end -= 1;
  return [bytes.subarray(0, end).toString('utf8'), true];
}

/** Lets everything else that waits in this process run first. */
export type GiveWay = () => Promise<void>;
export const runtimeGiveWay: GiveWay = () => new Promise((resolve) => setImmediate(resolve));

const CHARS_BETWEEN_PAUSES = 32_768;

/** Gives way after every so many characters of work, so that one large call does not hold up the others. */
export class Breather {
  readonly #giveWay: GiveWay;
  #done = 0;

  constructor(giveWay: GiveWay) {
    this.#giveWay = giveWay;
  }

  async after(chars: number): Promise<void> {
    this.#done += chars;
    if (this.#done < CHARS_BETWEEN_PAUSES) return;
    this.#done = 0;
    await this.#giveWay();
  }
}
