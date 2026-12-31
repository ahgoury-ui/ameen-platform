/**
 * Talks to the public API. A message has one key from its first try to its last: when an answer is
 * lost, or the node that worked on it stops, asking again with the key gives the answer that was
 * made, and nothing is done twice.
 */
import type { ConsentItem, Failure, Handoff, HeardWords, Json, Opened, Reply, Sound } from './types.js';

export interface ClientOptions {
  readonly fetch: typeof fetch;
  /** The customer's token, or nothing when nobody has signed in. `renew` when the last one was refused. */
  readonly token: (renew: boolean) => Promise<string | undefined>;
  readonly newKey: () => string;
  readonly wait: (ms: number) => Promise<void>;
}

/** Why a request was not served, in the words of the server. */
export class RequestFailed extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.message);
    this.failure = failure;
  }
}

/** Of a text that was spoken: how sure it was heard, and the question that had been spoken to its end before. */
export interface Heard {
  readonly certainty?: number;
  readonly after?: string;
  /** What the server gave with the text. Without it the text is not taken as spoken. */
  readonly proof: string;
}
/** Part of an answer, or a sentence of the platform by its name. */
export type Say = { readonly turnId: string; readonly part: number } | { readonly say: 'notice' | 'working' | 'person' };
export type Input = { readonly kind: 'text'; readonly text: string; readonly heard?: Heard } | { readonly kind: 'ui_action'; readonly actionId: string; readonly value?: Json };
export type Answer = ({ readonly token: string } | { readonly question: string }) & { readonly accepted: boolean };

const TRIES = 6;
/** Whoever speaks does not wait as long: they can say it again, or write. */
const SPOKEN_TRIES = 2;
const LOST: Failure = { code: 'unavailable', message: '', retryable: true };

interface Attempt<T> {
  readonly value?: T;
  readonly failure?: Failure;
  readonly status?: number;
  readonly afterMs?: number;
  /** Whether a token went with it. */
  readonly signed?: boolean;
}

/** The answer in a stream of server-sent events, or why there is none. A stream that ends without either was cut off. */
export async function readStream(response: Response, onStage: () => void): Promise<Reply | Failure> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let waiting = '';
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) return LOST;
    waiting += decoder.decode(part.value, { stream: true });
    const blocks = waiting.split('\n\n');
    waiting = blocks.pop() ?? '';
    for (const block of blocks) {
      const lines = block.split('\n');
      const field = (name: string): string | undefined => lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
      const [event, data] = [field('event'), field('data')];
      if (event === 'status') onStage();
      if (event === 'done' && data !== undefined) return JSON.parse(data) as Reply;
      if (event === 'error' && data !== undefined) return (JSON.parse(data) as { error: Failure }).error;
    }
  }
}

export class Client {
  readonly #options: ClientOptions;
  constructor(options: ClientOptions) {
    this.#options = options;
  }

  async #once<T>(path: string, body: object | undefined, renew: boolean, read: (response: Response) => Promise<T | Failure>): Promise<Attempt<T>> {
    const { token: tokenOf, fetch } = this.#options;
    let signed = false;
    try {
      const token = await tokenOf(renew);
      signed = token !== undefined;
      const response = await fetch(path, {
        method: body ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}),
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
      });
      const { status } = response;
      const afterMs = Number(response.headers.get('retry-after') ?? 0) * 1000 || 0;
      if (!response.ok) return { failure: ((await response.json()) as { error?: Failure }).error ?? LOST, status, afterMs, signed };
      const value = await read(response);
      return typeof value === 'object' && value !== null && 'retryable' in value ? { failure: value as Failure, status } : { value: value as T, status };
    } catch {
      // The line broke, or what came was no answer.
      return { failure: LOST };
    }
  }

  async #ask<T>(path: string, body: object | undefined, read: (response: Response) => Promise<T | Failure> = async (response) => (await response.json()) as T, most = TRIES): Promise<T> {
    let renewed = false;
    let renew = false;
    for (let tries = 1; ; tries += 1) {
      const { value, failure, status, afterMs = 0, signed } = await this.#once(path, body, renew, read);
      renew = false;
      if (failure === undefined) return value as T;
      // Where others at this address failed to sign in too often, a token that ran out is told as a limit.
      if ((status === 401 || (status === 429 && signed)) && !renewed) {
        renewed = true;
        renew = true;
        continue;
      }
      // A limit is told, not waited for in silence; anything else that may pass is tried again.
      if (!failure.retryable || status === 429 || tries >= most) throw new RequestFailed(failure);
      await this.#options.wait(Math.max(afterMs, Math.min(250 * 2 ** (tries - 1), 4000)));
    }
  }

  open(locale: string | undefined): Promise<Opened> {
    return this.#ask('/v1/disclosure', locale === undefined ? {} : { locale });
  }

  /** One message, tried until it is answered. The same `key` again after a failure is the same message. */
  chat(sessionId: string, locale: string, key: string, input: Input, onStage: () => void): Promise<Reply> {
    return this.#settled((idempotencyKey) => this.#ask('/v1/chat/stream', { sessionId, idempotencyKey, locale, input }, (response) => readStream(response, onStage)), key);
  }

  confirm(sessionId: string, locale: string, key: string, answer: Answer): Promise<Reply> {
    return this.#settled((idempotencyKey) => this.#ask('/v1/chat/confirm', { sessionId, idempotencyKey, locale, ...answer }), key);
  }

  /** What people wrote since the message `after`, which with everything before it counts as arrived from then on. */
  messages(sessionId: string, locale: string, after: string | undefined): Promise<Handoff> {
    return this.#ask('/v1/chat/messages', { sessionId, locale, ...(after === undefined ? {} : { after }) });
  }

  /** An answer may itself say that it could not be given yet: the same key again goes on with it. */
  async #settled(ask: (key: string) => Promise<Reply>, key: string): Promise<Reply> {
    for (let tries = 1; ; tries += 1) {
      const reply = await ask(key);
      if (!reply.error?.retryable || tries >= 3) return reply;
      await this.#options.wait(500 * tries);
    }
  }

  async consents(locale: string): Promise<readonly ConsentItem[]> {
    return (await this.#ask<{ items: readonly ConsentItem[] }>(`/v1/consent?locale=${encodeURIComponent(locale)}`, undefined)).items;
  }

  agree(locale: string, { purpose, version }: ConsentItem): Promise<unknown> {
    return this.#ask('/v1/consent', { purpose, version, granted: true, locale });
  }

  agreeToSpeak(sessionId: string, version: string): Promise<unknown> {
    return this.#ask('/v1/voice/start', { sessionId, version });
  }

  listen(sessionId: string, locale: string, sound: string): Promise<HeardWords> {
    return this.#ask('/v1/voice/listen', { sessionId, locale, sound }, undefined, SPOKEN_TRIES);
  }

  speak(sessionId: string, locale: string, what: Say): Promise<Sound> {
    return this.#ask('/v1/voice/speak', { sessionId, locale, ...what }, undefined, SPOKEN_TRIES);
  }

  /** The digits by which this customer signs in to a call of theirs. */
  callCode(): Promise<{ readonly digits: string; readonly seconds: number }> {
    return this.#ask('/v1/calls/code', {});
  }

  newKey(): string {
    return this.#options.newKey();
  }
}
