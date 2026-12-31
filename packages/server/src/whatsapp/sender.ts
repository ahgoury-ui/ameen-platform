/**
 * Sending, once or not known. The provider has no key by which it would tell a second sending of
 * the same message, so what is sent is written down before it goes: a message whose answer was
 * lost is never sent again by itself. Its reference comes back with every status, and by that it
 * is known after all. Decision 0124.
 */
import type { Outbound } from '@ameen/action-gateway';
import { LIMITS, WINDOW_CLOSED, outcomeOf, wireBody, type Delivery, type DeliveryState, type OutMessage, type Sender } from '@ameen/channels';
import { ErrorCodes, isPlatformError, type JsonObject, type KeyValueStore, type TenantScope } from '@ameen/kernel';
import type { Secrets } from '@ameen/model-gateway';
import { keyOf, lineOf } from './people.js';
import type { WhatsAppSettings } from './settings.js';

export const SENT = 'server.whatsapp.sent';
const KEPT_MS = 8 * 24 * 3_600_000;
const TIMEOUT_MS = 15_000;
const MAX_REPLY = 65_536;
const TRIES = 4;
const FIRST_WAIT_MS = 1000;
/** A message is not sent in the last minute of the window: it would arrive after it. */
const MARGIN_MS = 60_000;

/** `trying`: it is on its way, or the process stopped while it was. `unknown`: nobody can tell. */
export type SentState = 'trying' | 'unknown' | 'taken' | DeliveryState;
export interface SentRecord {
  readonly state: SentState;
  /** When the provider took it, or when it was tried. */
  readonly at: number;
  /** The digest of the provider's id for it. */
  readonly id?: string;
  readonly code?: number;
}
/** `waits`: nothing was sent, and it is worth trying again later. */
export type Went = { readonly how: 'sent'; readonly record: SentRecord } | { readonly how: 'unknown' } | { readonly how: 'waits' } | { readonly how: 'never'; readonly why: 'window_closed' | 'refused'; readonly code?: number };

export interface SenderDeps {
  readonly kv: KeyValueStore;
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly secrets: Pick<Secrets, 'resolve' | 'forget'>;
  /** The address of the provider's interface, with its version. */
  readonly api: string;
  readonly digest: (id: string) => string;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  /** A message that will not arrive, or of which that is not known. */
  readonly onLost: (scope: TenantScope, line: string, why: string, code?: number) => Promise<void>;
}
export interface Letter {
  readonly line: string;
  readonly ref: string;
  readonly to: Sender;
  /** When the customer last wrote. */
  readonly wroteAt: number;
  readonly message: OutMessage;
}
export interface Sending {
  send(scope: TenantScope, settings: WhatsAppSettings, letter: Letter): Promise<Went>;
  get(scope: TenantScope, ref: string): Promise<SentRecord | undefined>;
  /** What the provider says became of a message. One that is not ours, or says nothing new, changes nothing. */
  delivered(scope: TenantScope, delivery: Delivery): Promise<void>;
  collect(scope: TenantScope, line: string): Promise<readonly SentRecord[]>;
  forget(scope: TenantScope, line: string): Promise<number>;
}

/** Forward only: a late `sent` changes nothing about a message that was read or that failed. */
const RANK: Readonly<Record<SentState, number>> = { trying: 0, unknown: 0, taken: 1, sent: 2, delivered: 3, read: 4, failed: 5 };
export const isOpen = (wroteAt: number, now: number): boolean => now < wroteAt + LIMITS.windowMs - MARGIN_MS;
export const refOf = (line: string, name: string): string => `${keyOf(line)}.${name}`;
const REF = /^[a-h]{44}\.[A-Za-z0-9_.-]{1,200}$/;

class Post implements Sending {
  readonly #deps: SenderDeps;

  constructor(deps: SenderDeps) {
    this.#deps = deps;
  }

  async #read(scope: TenantScope, ref: string): Promise<{ readonly record: SentRecord; readonly version: number } | undefined> {
    const found = await this.#deps.kv.get<JsonObject>(scope, SENT, ref);
    return found && { record: found.value as unknown as SentRecord, version: found.version };
  }

  #put(scope: TenantScope, ref: string, record: SentRecord, ifVersion: number): Promise<number> {
    return this.#deps.kv.set(scope, SENT, ref, record as unknown as JsonObject, { ifVersion, ttlMs: KEPT_MS });
  }

  async get(scope: TenantScope, ref: string): Promise<SentRecord | undefined> {
    return (await this.#read(scope, ref))?.record;
  }

  /** Writes how it went, unless a status came first and says more. */
  async #settle(scope: TenantScope, ref: string, record: SentRecord): Promise<SentRecord> {
    for (;;) {
      const there = await this.#read(scope, ref);
      // Erased meanwhile: it does not come back.
      if (!there) return record;
      if (RANK[there.record.state] >= RANK[record.state] && there.record.state !== 'trying') return there.record;
      try {
        await this.#put(scope, ref, record, there.version);
        return record;
      } catch (error) {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
      }
    }
  }

  /** One request. `before`: it never left, so nothing was sent. */
  async #post(scope: TenantScope, { numberId, accessTokenRef }: WhatsAppSettings, { to, message, ref }: Letter): Promise<ReturnType<typeof outcomeOf> | { readonly kind: 'before' }> {
    const { outbound, secrets, api } = this.#deps;
    let pinned: Awaited<ReturnType<Outbound['check']>>;
    let token: string;
    try {
      token = (await secrets.resolve(scope, accessTokenRef as Parameters<Secrets['resolve']>[1])).reveal();
      pinned = await outbound.check(scope.tenantId, `${api}/${numberId}/messages`);
    } catch {
      return { kind: 'before' };
    }
    try {
      const reply = await outbound.send(pinned, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(wireBody(to, message, ref)), maxResponseBytes: MAX_REPLY, timeoutMs: TIMEOUT_MS });
      return outcomeOf(reply.status, new TextDecoder().decode(reply.body));
    } catch {
      return { kind: 'unknown' };
    }
  }

  async #tries(scope: TenantScope, settings: WhatsAppSettings, letter: Letter): Promise<Went> {
    const { secrets, digest, now, wait } = this.#deps;
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await this.#post(scope, settings, letter);
      if (outcome.kind === 'taken') return { how: 'sent', record: await this.#settle(scope, letter.ref, { state: 'taken', at: now(), id: digest(outcome.id) }) };
      if (outcome.kind === 'unknown') return { how: 'unknown' };
      // A token that was replaced is read again, once.
      const replaced = outcome.kind === 'refused' && outcome.code === 190 && attempt === 1;
      if (replaced) secrets.forget(settings.accessTokenRef as Parameters<Secrets['forget']>[0]);
      if (outcome.kind === 'refused' && !outcome.again && !replaced) return { how: 'never', why: outcome.code === WINDOW_CLOSED ? 'window_closed' : 'refused', code: outcome.code };
      if (attempt >= TRIES) return { how: 'waits' };
      if (!replaced) await wait(FIRST_WAIT_MS * 2 ** (attempt - 1));
    }
  }

  async send(scope: TenantScope, settings: WhatsAppSettings, letter: Letter): Promise<Went> {
    const { kv, now, onLost } = this.#deps;
    const { ref, line, wroteAt } = letter;
    const known = (await this.#read(scope, ref))?.record;
    if (known?.state === 'failed') return { how: 'never', why: known.code === WINDOW_CLOSED ? 'window_closed' : 'refused' };
    // It was on its way when a process stopped. Whether it arrived is not known, so it is not sent again.
    if (known && (known.state === 'trying' || known.state === 'unknown')) {
      if (known.state === 'trying') {
        await this.#settle(scope, ref, { state: 'unknown', at: known.at });
        await onLost(scope, line, 'not_known');
      }
      return { how: 'unknown' };
    }
    if (known) return { how: 'sent', record: known };
    if (!isOpen(wroteAt, now())) {
      await onLost(scope, line, 'window_closed');
      return { how: 'never', why: 'window_closed' };
    }
    await this.#put(scope, ref, { state: 'trying', at: now() }, 0);
    const went = await this.#tries(scope, settings, letter);
    // Nothing was sent: the next try begins as the first did.
    if (went.how === 'waits') await kv.delete(scope, SENT, ref);
    if (went.how === 'unknown') {
      const after = await this.#settle(scope, ref, { state: 'unknown', at: now() });
      if (after.state !== 'unknown') return { how: 'sent', record: after };
      await onLost(scope, line, 'not_known');
    }
    if (went.how === 'never') {
      await this.#settle(scope, ref, { state: 'failed', at: now(), ...(went.code === undefined ? {} : { code: went.code }) });
      await onLost(scope, line, went.why, went.code);
    }
    return went;
  }

  async delivered(scope: TenantScope, { ref, state, at, code, id }: Delivery): Promise<void> {
    const { digest, onLost } = this.#deps;
    if (ref === undefined || !REF.test(ref)) return;
    for (;;) {
      const there = await this.#read(scope, ref);
      if (!there || RANK[state] <= RANK[there.record.state]) return;
      const { at: before, ...rest } = there.record;
      // When it was taken is what a yes is compared with. For one that was not known, that is when the provider says it went.
      const known = RANK[there.record.state] > 0;
      try {
        await this.#put(scope, ref, { ...rest, id: digest(id), state, at: known ? before : Math.max(before, at), ...(code === undefined ? {} : { code }) }, there.version);
        if (state === 'failed') await onLost(scope, lineOf(ref.slice(0, ref.indexOf('.'))), code === WINDOW_CLOSED ? 'window_closed' : 'failed', code);
        return;
      } catch (error) {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
      }
    }
  }

  async collect(scope: TenantScope, line: string): Promise<readonly SentRecord[]> {
    const { kv } = this.#deps;
    const { items } = await kv.list(scope, SENT, { prefix: `${keyOf(line)}.`, limit: 500 });
    return items.map(({ value }) => value as unknown as SentRecord);
  }

  async forget(scope: TenantScope, line: string): Promise<number> {
    const { kv } = this.#deps;
    let gone = 0;
    for (;;) {
      const { items } = await kv.list(scope, SENT, { prefix: `${keyOf(line)}.`, limit: 500 });
      if (items.length === 0) return gone;
      for (const { key } of items) if (await kv.delete(scope, SENT, key)) gone += 1;
    }
  }
}

export const createSender = (deps: SenderDeps): Sending => new Post(deps);
