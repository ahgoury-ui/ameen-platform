/** What a secret store is to the router, and what the remote ones share. */
import { ErrorCodes, SecretValue, isPlatformError, type Clock, type SecretRef } from '@ameen/kernel';
import { fail, objectOf, textOf, type Plain, type Wait } from '../common.js';
import { createOutbound, type Destination, type Fetcher, type OutboundRequest } from '../outbound/guard.js';

/** Reads a secret that is on this machine (`env` or `file`), for the sign-in of a remote store. */
export type LocalSecrets = (ref: SecretRef) => Promise<SecretValue>;

export interface SecretAdapter {
  /** The first part of the references it answers. */
  readonly scheme: string;
  /** On this machine: read again each time, never kept, and usable for the sign-in of a remote store. */
  readonly local: boolean;
  read(locator: string, local: LocalSecrets): Promise<SecretValue>;
}

/** How the remote adapters reach their store. */
export interface RemoteOptions {
  readonly fetcher: Fetcher;
  readonly clock: Clock;
  readonly wait: Wait;
}

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 262_144;

/** Every failure to get a secret has this code. The reason is one of ours: what a store answered is never repeated. */
export const missing = (reason: string): Error => fail(ErrorCodes.CREDENTIAL_MISSING, reason);

export class RefusedByStore extends Error {
  override readonly name = 'RefusedByStore';
}

/** Sends one request and reads its JSON object. Throws `RefusedByStore` for 401 and 403. */
export type AskStore = (request: Omit<OutboundRequest, 'timeoutMs' | 'maxResponseBytes'>) => Promise<{ readonly body: Plain; readonly text: string }>;

export function createAsk(options: RemoteOptions, destinations: readonly Destination[]): AskStore {
  const outbound = createOutbound({ fetcher: options.fetcher, wait: options.wait, destinations });
  return async (request) => {
    const reply = await outbound.send({ ...request, timeoutMs: TIMEOUT_MS, maxResponseBytes: MAX_RESPONSE_BYTES });
    if (reply.status >= 300) {
      reply.close();
      if (reply.status === 401 || reply.status === 403) throw new RefusedByStore('refused');
      throw missing(reply.status === 404 ? 'secret_not_found' : 'secret_store_failed');
    }
    const text = await reply.text();
    return { body: parsedObject(text), text };
  };
}

function parsedObject(text: string): Plain {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}

/** A value that has to be there. */
export function secretText(value: unknown): SecretValue {
  const text = textOf(value);
  if (text === '') throw missing('secret_empty');
  return new SecretValue(text);
}

export interface Token<T> {
  readonly value: T;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}

/** Tokens are used for no longer than this, however long the store says they live. */
const LONGEST_MS = 3_600_000;
const MARGIN_MS = 60_000;

/** Seconds as a number, or as the text some stores send. */
export function expiry(clock: Clock, seconds: unknown): number {
  const lifetime = Number(seconds);
  return clock.now() + (Number.isFinite(lifetime) && lifetime > 0 ? Math.min(lifetime * 1000, LONGEST_MS) : 0);
}

/** The sign-in of a remote store: obtained when needed, used until shortly before it ends, and obtained again when the store refuses it. */
export class SignIn<T> {
  readonly #clock: Clock;
  readonly #obtain: (local: LocalSecrets) => Promise<Token<T>>;
  #token: Token<T> | undefined;

  constructor(clock: Clock, obtain: (local: LocalSecrets) => Promise<Token<T>>) {
    this.#clock = clock;
    this.#obtain = obtain;
  }

  async #current(local: LocalSecrets): Promise<T> {
    if (!this.#token || this.#token.expiresAt - MARGIN_MS <= this.#clock.now()) this.#token = await this.#obtain(local);
    return this.#token.value;
  }

  async with<R>(local: LocalSecrets, use: (token: T) => Promise<R>): Promise<R> {
    for (let turn = 0; ; turn += 1) {
      try {
        return await use(await this.#current(local));
      } catch (error) {
        this.#token = undefined;
        if (error instanceof RefusedByStore && turn === 0) continue;
        throw isPlatformError(error) ? error : missing('secret_store_refused');
      }
    }
  }
}
