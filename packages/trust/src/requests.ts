/**
 * Data-subject requests: a person asks what is held about them, or asks for it to be corrected,
 * erased or handed over. Each request has a clock that starts when it is received (30 days unless
 * configured otherwise). The clock is read from the injected `Clock` only.
 *
 * The ledger names a request by its id, never by the person. What a request collected is returned
 * to the caller and not stored: the request keeps a digest of it.
 */
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  cryptoRegistry,
  isPlatformError,
  isoTimestamp,
  systemClock,
  type ActorRef,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type IdGenerator,
  type IsoTimestamp,
  type JsonObject,
  type JsonValue,
  type Page,
  type StoragePort,
  type TenantScope,
} from '@ameen/kernel';
import { checkActor, checkName, checkText, checkTime, invalid, iso } from './checks.js';

export const REQUESTS = 'trust.requests';
const DAY_MS = 86_400_000;

export const REQUEST_TYPES = Object.freeze(['access', 'rectification', 'erasure', 'portability'] as const);
export type RequestType = (typeof REQUEST_TYPES)[number];
export type RequestStatus = 'open' | 'in_progress' | 'completed' | 'rejected';

export interface RequestNote {
  readonly at: IsoTimestamp;
  readonly by: ActorRef;
  readonly text: string;
}

export interface DataSubjectRequest {
  readonly id: string;
  readonly subjectId: string;
  readonly type: RequestType;
  readonly status: RequestStatus;
  readonly channel: string;
  readonly receivedAt: IsoTimestamp;
  /** The answer is in time up to and including this moment. */
  readonly dueAt: IsoTimestamp;
  /** Set once the deadline passed with the request still unanswered; it stays set. */
  readonly overdueSince?: IsoTimestamp;
  readonly assignee?: string;
  readonly notes: readonly RequestNote[];
  /** What was done, per source: counts, digests and reasons. No personal data. */
  readonly outcome?: JsonObject;
  readonly closedAt?: IsoTimestamp;
  /** True when it was closed after `dueAt`. */
  readonly closedLate?: boolean;
}

/** Where personal data about someone may be held. Trust supplies consent records and the ledger; other packages add theirs. */
export interface DataSubjectSource {
  readonly name: string;
  /** Everything held about the person, as JSON. */
  collect(scope: TenantScope, subjectId: string): Promise<JsonValue>;
  /** Erases what may be erased and returns how many items went. Absent when the source keeps its data. */
  erase?(scope: TenantScope, subjectId: string): Promise<number>;
  /** Why this source keeps data that an erasure asks for; stated in the outcome. */
  readonly retainedBecause?: string;
}

export type RequestClock =
  | { readonly state: 'running'; readonly remainingMs: number }
  | { readonly state: 'overdue'; readonly overdueMs: number }
  | { readonly state: 'closed'; readonly late: boolean };

export interface Fulfilment {
  readonly request: DataSubjectRequest;
  /** For access and portability: what each source holds. Handed to the caller, never stored. */
  readonly data?: Readonly<Record<string, JsonValue>>;
}

export interface DataSubjectRequests {
  open(scope: TenantScope, input: { readonly subjectId: string; readonly type: RequestType; readonly channel: string; readonly actor: ActorRef; readonly receivedAt?: IsoTimestamp }): Promise<DataSubjectRequest>;
  get(scope: TenantScope, id: string): Promise<DataSubjectRequest | undefined>;
  /** Soonest deadline first. */
  list(scope: TenantScope, options?: { readonly status?: RequestStatus; readonly limit?: number; readonly cursor?: string }): Promise<Page<DataSubjectRequest>>;
  assign(scope: TenantScope, id: string, input: { readonly assignee: string; readonly actor: ActorRef }): Promise<DataSubjectRequest>;
  note(scope: TenantScope, id: string, input: { readonly text: string; readonly actor: ActorRef }): Promise<DataSubjectRequest>;
  /** Carries the request out against every source and completes it. If a source fails, the request stays open and the call rejects. */
  fulfil(scope: TenantScope, id: string, input: { readonly actor: ActorRef; readonly summary?: string }): Promise<Fulfilment>;
  reject(scope: TenantScope, id: string, input: { readonly reason: string; readonly actor: ActorRef }): Promise<DataSubjectRequest>;
  /** Where the request's clock stands now. */
  clock(request: DataSubjectRequest): RequestClock;
  /** Marks the unanswered requests whose deadline has passed and records each once on the ledger. Returns the newly marked. */
  sweepOverdue(scope: TenantScope): Promise<readonly DataSubjectRequest[]>;
  /** Deletes requests closed before `before`. Returns how many. */
  purgeClosed(scope: TenantScope, before: IsoTimestamp): Promise<number>;
}

export interface RequestsOptions {
  readonly storage: StoragePort;
  readonly ledger: AuditLedgerPort;
  readonly sources: readonly DataSubjectSource[];
  readonly ids: IdGenerator;
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** Days from receipt to deadline. Default 30. */
  readonly responseDays?: number;
}

const isOpen = (request: DataSubjectRequest): boolean => request.status === 'open' || request.status === 'in_progress';
const asJson = (value: object): JsonObject => value as unknown as JsonObject;
const SYSTEM: ActorRef = { kind: 'system', id: 'trust.requests' };

interface Carried {
  readonly sources: Record<string, JsonObject>;
  readonly data?: Record<string, JsonValue>;
}

class Requests implements DataSubjectRequests {
  readonly #storage: StoragePort;
  readonly #ledger: AuditLedgerPort;
  readonly #sources: readonly DataSubjectSource[];
  readonly #ids: IdGenerator;
  readonly #clock: Clock;
  readonly #crypto: CryptoRegistry;
  readonly #responseMs: number;

  constructor(options: RequestsOptions) {
    const days = options.responseDays ?? 30;
    if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw invalid('responseDays must be a whole number from 1 to 366');
    options.sources.forEach((source) => checkName(source.name, 'source'));
    if (new Set(options.sources.map((source) => source.name)).size !== options.sources.length) throw invalid('two sources have the same name');
    this.#storage = options.storage;
    this.#ledger = options.ledger;
    this.#sources = options.sources;
    this.#ids = options.ids;
    this.#clock = options.clock ?? systemClock;
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#responseMs = days * DAY_MS;
  }

  #now(): IsoTimestamp {
    return isoTimestamp(this.#clock);
  }

  #record(scope: TenantScope, type: string, actor: ActorRef, id: string, data: JsonObject): Promise<unknown> {
    return this.#ledger.append(scope, { type, actor, subject: `dsr:${id}`, data, occurredAt: this.#now() });
  }

  async #load(scope: TenantScope, id: string): Promise<{ request: DataSubjectRequest; version: number }> {
    const stored = await this.#storage.documents.get(scope, REQUESTS, checkText(id, 'request id'));
    if (!stored) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no such request');
    return { request: stored.value as unknown as DataSubjectRequest, version: stored.version };
  }

  async #save(scope: TenantScope, request: DataSubjectRequest, ifVersion: number): Promise<DataSubjectRequest> {
    await this.#storage.documents.put(scope, REQUESTS, request.id, asJson(request), { ifVersion });
    return request;
  }

  #workable(request: DataSubjectRequest): void {
    if (!isOpen(request)) throw new PlatformError(ErrorCodes.CONFLICT, `the request is already ${request.status}`);
  }

  #noted(request: DataSubjectRequest, by: ActorRef, text: string): readonly RequestNote[] {
    return [...request.notes, { at: this.#now(), by, text }];
  }

  clock(request: DataSubjectRequest): RequestClock {
    if (!isOpen(request)) return { state: 'closed', late: request.closedLate === true };
    const left = Date.parse(request.dueAt) - this.#clock.now();
    return left >= 0 ? { state: 'running', remainingMs: left } : { state: 'overdue', overdueMs: -left };
  }

  async open(scope: TenantScope, input: { readonly subjectId: string; readonly type: RequestType; readonly channel: string; readonly actor: ActorRef; readonly receivedAt?: IsoTimestamp }): Promise<DataSubjectRequest> {
    if (!REQUEST_TYPES.includes(input.type)) throw invalid('unknown type of request');
    const actor = checkActor(input.actor);
    const received = input.receivedAt === undefined ? this.#clock.now() : checkTime(input.receivedAt, 'receivedAt');
    if (received > this.#clock.now()) throw invalid('a request cannot be received in the future');
    const request: DataSubjectRequest = {
      id: this.#ids.next('dsr'),
      subjectId: checkText(input.subjectId, 'subjectId'),
      type: input.type,
      status: 'open',
      channel: checkText(input.channel, 'channel', 64),
      receivedAt: iso(received),
      dueAt: iso(received + this.#responseMs),
      notes: [],
    };
    await this.#record(scope, 'dsr.opened', actor, request.id, { type: request.type, receivedAt: request.receivedAt, dueAt: request.dueAt });
    return this.#save(scope, request, 0);
  }

  async get(scope: TenantScope, id: string): Promise<DataSubjectRequest | undefined> {
    return (await this.#storage.documents.get(scope, REQUESTS, checkText(id, 'request id')))?.value as DataSubjectRequest | undefined;
  }

  async list(scope: TenantScope, options: { readonly status?: RequestStatus; readonly limit?: number; readonly cursor?: string } = {}): Promise<Page<DataSubjectRequest>> {
    const { status, limit, cursor } = options;
    const page = await this.#storage.documents.query(scope, REQUESTS, {
      orderBy: { field: 'dueAt', direction: 'asc' },
      ...(status === undefined ? {} : { where: { status } }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    const items = page.items.map((item) => item.value as unknown as DataSubjectRequest);
    return page.cursor === undefined ? { items } : { items, cursor: page.cursor };
  }

  async assign(scope: TenantScope, id: string, input: { readonly assignee: string; readonly actor: ActorRef }): Promise<DataSubjectRequest> {
    const { request, version } = await this.#load(scope, id);
    this.#workable(request);
    const assignee = checkText(input.assignee, 'assignee');
    return this.#save(scope, { ...request, status: 'in_progress', assignee, notes: this.#noted(request, checkActor(input.actor), 'assigned') }, version);
  }

  async note(scope: TenantScope, id: string, input: { readonly text: string; readonly actor: ActorRef }): Promise<DataSubjectRequest> {
    const { request, version } = await this.#load(scope, id);
    return this.#save(scope, { ...request, notes: this.#noted(request, checkActor(input.actor), checkText(input.text, 'note', 2000)) }, version);
  }

  /** Runs every source for the request. Returns what goes in the outcome, and the collected data when the type calls for it. */
  async #carryOut(scope: TenantScope, request: DataSubjectRequest): Promise<Carried> {
    const sources: Record<string, JsonObject> = {};
    if (request.type === 'rectification') return { sources };
    const data: Record<string, JsonValue> = {};
    for (const source of this.#sources) {
      if (request.type !== 'erasure') {
        const held = await source.collect(scope, request.subjectId);
        data[source.name] = held;
        sources[source.name] = { digest: asJson(this.#crypto.hash('sha-256', canonicalJson(held))) };
      } else if (source.erase) {
        sources[source.name] = { erased: await source.erase(scope, request.subjectId) };
      } else {
        sources[source.name] = { erased: 0, retained: source.retainedBecause ?? 'this source keeps its records' };
      }
    }
    return request.type === 'erasure' ? { sources } : { sources, data };
  }

  async fulfil(scope: TenantScope, id: string, input: { readonly actor: ActorRef; readonly summary?: string }): Promise<Fulfilment> {
    const actor = checkActor(input.actor);
    const summary = input.summary === undefined ? undefined : checkText(input.summary, 'summary', 2000);
    const { request, version } = await this.#load(scope, id);
    this.#workable(request);
    if (request.type === 'rectification' && summary === undefined) throw invalid('a rectification is completed with a summary of what was corrected');
    let done: Carried;
    try {
      done = await this.#carryOut(scope, request);
    } catch (error) {
      const code = isPlatformError(error) ? error.code : ErrorCodes.INTERNAL;
      await this.#record(scope, 'dsr.fulfilment_failed', actor, id, { type: request.type, error: code });
      throw error;
    }
    const closedAt = this.#now();
    const closedLate = Date.parse(closedAt) > Date.parse(request.dueAt);
    const outcome: JsonObject = { sources: done.sources, ...(summary === undefined ? {} : { summary }) };
    await this.#record(scope, 'dsr.completed', actor, id, { type: request.type, closedLate, sources: done.sources });
    const completed = await this.#save(scope, { ...request, status: 'completed', outcome, closedAt, closedLate, notes: this.#noted(request, actor, 'completed') }, version);
    return done.data ? { request: completed, data: done.data } : { request: completed };
  }

  async reject(scope: TenantScope, id: string, input: { readonly reason: string; readonly actor: ActorRef }): Promise<DataSubjectRequest> {
    const actor = checkActor(input.actor);
    const reason = checkText(input.reason, 'reason', 2000);
    const { request, version } = await this.#load(scope, id);
    this.#workable(request);
    const closedAt = this.#now();
    const closedLate = Date.parse(closedAt) > Date.parse(request.dueAt);
    await this.#record(scope, 'dsr.rejected', actor, id, { type: request.type, closedLate });
    return this.#save(scope, { ...request, status: 'rejected', outcome: { rejected: reason }, closedAt, closedLate, notes: this.#noted(request, actor, 'rejected') }, version);
  }

  /** Every stored request that `match` selects, read page by page. */
  async #all(scope: TenantScope, where: Record<string, string>, match: (request: DataSubjectRequest) => boolean): Promise<{ request: DataSubjectRequest; version: number }[]> {
    const found: { request: DataSubjectRequest; version: number }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#storage.documents.query(scope, REQUESTS, { where, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      for (const item of page.items) {
        const request = item.value as unknown as DataSubjectRequest;
        if (match(request)) found.push({ request, version: item.version });
      }
      cursor = page.cursor;
    } while (cursor !== undefined);
    return found;
  }

  async sweepOverdue(scope: TenantScope): Promise<readonly DataSubjectRequest[]> {
    const now = this.#clock.now();
    const late = (request: DataSubjectRequest): boolean => request.overdueSince === undefined && now > Date.parse(request.dueAt);
    const due = [...(await this.#all(scope, { status: 'open' }, late)), ...(await this.#all(scope, { status: 'in_progress' }, late))];
    const marked: DataSubjectRequest[] = [];
    for (const { request, version } of due) {
      await this.#record(scope, 'dsr.overdue', SYSTEM, request.id, { type: request.type, dueAt: request.dueAt });
      marked.push(await this.#save(scope, { ...request, overdueSince: request.dueAt }, version));
    }
    return marked;
  }

  async purgeClosed(scope: TenantScope, before: IsoTimestamp): Promise<number> {
    const cutoff = checkTime(before, 'before');
    const old = (request: DataSubjectRequest): boolean => request.closedAt !== undefined && Date.parse(request.closedAt) < cutoff;
    const closed = [...(await this.#all(scope, { status: 'completed' }, old)), ...(await this.#all(scope, { status: 'rejected' }, old))];
    let removed = 0;
    for (const { request } of closed) if (await this.#storage.documents.delete(scope, REQUESTS, request.id)) removed += 1;
    return removed;
  }
}

export function createDataSubjectRequests(options: RequestsOptions): DataSubjectRequests {
  return new Requests(options);
}
