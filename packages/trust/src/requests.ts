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
  cryptoRegistry,
  isPlatformError,
  isoTimestamp,
  systemClock,
  type ActorRef,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type DataSubjectSource,
  type IdGenerator,
  type IsoTimestamp,
  type JsonObject,
  type JsonValue,
  type Page,
  type StoragePort,
  type TenantScope,
} from '@ameen/kernel';
import { checkActor, checkName, checkText, checkTime, invalid, iso } from './checks.js';
import type { Erasures } from './erasures.js';
import { collectFrom, eraseFrom, type SourceOutcomes } from './fulfilment.js';
import { personNames, type PersonNames } from './persons.js';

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
  /** True once the ledger holds the `dsr.overdue` entry of this request. */
  readonly overdueRecorded?: boolean;
  /** When a sweep took it on itself to record that entry; another sweep leaves the request alone for a while. */
  readonly overdueClaimedAt?: IsoTimestamp;
  /** When a call took it on itself to carry the request out; another call, and a rejection, are refused for a while. */
  readonly fulfilmentClaimedAt?: IsoTimestamp;
  /** For an erasure that is not completed yet: how many items each source has erased so far. */
  readonly erasedSoFar?: Readonly<Record<string, number>>;
  readonly assignee?: string;
  readonly notes: readonly RequestNote[];
  /** What was done, per source: counts, digests and reasons. No personal data. */
  readonly outcome?: JsonObject;
  readonly closedAt?: IsoTimestamp;
  /** True when it was closed after `dueAt`. */
  readonly closedLate?: boolean;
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
  /** Carries the request out against every source and completes it. If a source fails, the request stays open, what was erased so far is kept on it, and the call rejects. */
  fulfil(scope: TenantScope, id: string, input: { readonly actor: ActorRef; readonly summary?: string }): Promise<Fulfilment>;
  reject(scope: TenantScope, id: string, input: { readonly reason: string; readonly actor: ActorRef }): Promise<DataSubjectRequest>;
  /** Where the request's clock stands now. */
  clock(request: DataSubjectRequest): RequestClock;
  /** Marks the unanswered requests whose deadline has passed and records each once on the ledger, however many sweeps run at once. Returns those this call recorded. */
  sweepOverdue(scope: TenantScope): Promise<readonly DataSubjectRequest[]>;
  /** Deletes requests closed before `before`. Returns how many. */
  purgeClosed(scope: TenantScope, before: IsoTimestamp): Promise<number>;
}

export interface RequestsOptions {
  readonly storage: StoragePort;
  readonly ledger: AuditLedgerPort;
  /** Read anew for every request: the server registers those of the other packages after this register is made. */
  readonly sources: readonly DataSubjectSource[];
  readonly ids: IdGenerator;
  /** Marks a person for the time of their erasure. */
  readonly erasures: Pick<Erasures, 'during'>;
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** How persons are named in entries. Default: by a plain digest. */
  readonly persons?: PersonNames;
  /** Days from receipt to deadline. Default 30. */
  readonly responseDays?: number;
}

const isOpen = (request: DataSubjectRequest): boolean => request.status === 'open' || request.status === 'in_progress';
const asJson = (value: object): JsonObject => value as unknown as JsonObject;
const SYSTEM: ActorRef = { kind: 'system', id: 'trust.requests' };
/** The register's own name as a source. */
const OWN_SOURCE = 'requests';
const OWN_RETAINED = 'requests are kept, with the identifier of the person and the notes, as the record that they were answered; the retention rule for requests removes them';
/** How long a sweep that took a request on is left to record it before another sweep takes over; the same for a call that carries a request out. */
const CLAIM_MS = 15 * 60_000;
const SAVE_ATTEMPTS = 4;

interface Carried {
  readonly sources: SourceOutcomes;
  readonly data?: Record<string, JsonValue>;
  /** The version of the stored request after the work. */
  readonly version: number;
}

type Loaded = { request: DataSubjectRequest; version: number };

/** Every source has a name of its own, and none has the register's. */
export function checkSources(sources: readonly DataSubjectSource[]): void {
  sources.forEach((source) => checkName(source.name, 'source'));
  if (new Set([...sources.map((source) => source.name), OWN_SOURCE]).size !== sources.length + 1) throw invalid(`two sources have the same name; ${OWN_SOURCE} is the register's own`);
}

class Requests implements DataSubjectRequests {
  readonly #storage: StoragePort;
  readonly #ledger: AuditLedgerPort;
  readonly #given: readonly DataSubjectSource[];
  readonly #own: DataSubjectSource;
  readonly #ids: IdGenerator;
  readonly #erasures: Pick<Erasures, 'during'>;
  readonly #clock: Clock;
  readonly #crypto: CryptoRegistry;
  readonly #persons: PersonNames;
  readonly #responseMs: number;

  constructor(options: RequestsOptions) {
    const days = options.responseDays ?? 30;
    if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw invalid('responseDays must be a whole number from 1 to 366');
    // The register holds personal data itself: the person's identifier and the notes. It answers for it like any other source.
    const own: DataSubjectSource = {
      name: OWN_SOURCE,
      retainedBecause: OWN_RETAINED,
      collect: async (scope, subjectId) => (await this.#all(scope, { subjectId }, () => true)).map(({ request }) => asJson(request)),
    };
    this.#storage = options.storage;
    this.#ledger = options.ledger;
    this.#given = options.sources;
    this.#own = own;
    checkSources(options.sources);
    this.#ids = options.ids;
    this.#erasures = options.erasures;
    this.#clock = options.clock ?? systemClock;
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#persons = options.persons ?? personNames(this.#crypto);
    this.#responseMs = days * DAY_MS;
  }

  get #sources(): readonly DataSubjectSource[] {
    return [...this.#given, this.#own];
  }

  #now(): IsoTimestamp {
    return isoTimestamp(this.#clock);
  }

  /** Writes an entry. The ledger names a request by its id; a customer who acts is named by pseudonym. */
  async #record(scope: TenantScope, type: string, actor: ActorRef, id: string, data: JsonObject): Promise<unknown> {
    const by = await this.#persons.actor(scope, actor);
    return this.#ledger.append(scope, { type, actor: by, subject: `dsr:${id}`, data, occurredAt: this.#now() });
  }

  async #load(scope: TenantScope, id: string): Promise<Loaded> {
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

  /** Refuses while a call that carries the request out holds it. */
  #unclaimed(request: DataSubjectRequest): void {
    this.#workable(request);
    const held = request.fulfilmentClaimedAt !== undefined && this.#clock.now() - Date.parse(request.fulfilmentClaimedAt) < CLAIM_MS;
    if (held) throw new PlatformError(ErrorCodes.CONFLICT, 'the request is being carried out');
  }

  /** Applies `change` to the request as it is stored now, and again when someone else wrote meanwhile. What `change` throws ends it. */
  async #change(scope: TenantScope, id: string, change: (stored: DataSubjectRequest) => DataSubjectRequest): Promise<Loaded> {
    for (let attempt = 1; ; attempt += 1) {
      const { request, version } = await this.#load(scope, id);
      const next = change(request);
      try {
        return { request: next, version: (await this.#storage.documents.put(scope, REQUESTS, id, asJson(next), { ifVersion: version })).version };
      } catch (error) {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT || attempt >= SAVE_ATTEMPTS) throw error;
      }
    }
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
  async #carryOut(scope: TenantScope, { request, version }: Loaded): Promise<Carried> {
    if (request.type === 'rectification') return { sources: {}, version };
    if (request.type !== 'erasure') return { ...(await collectFrom(this.#sources, this.#crypto, scope, request.subjectId)), version };
    const erased: Record<string, number> = { ...request.erasedSoFar };
    let at = version;
    // What a source erased is written down at once, onto the request as it is then: a later source may fail, and a note may have been added.
    const progress = async (source: string, total: number): Promise<void> => {
      erased[source] = total;
      at = (await this.#change(scope, request.id, (stored) => (this.#workable(stored), { ...stored, erasedSoFar: { ...stored.erasedSoFar, ...erased } }))).version;
    };
    try {
      const sources = await this.#erasures.during(scope, request.subjectId, () => eraseFrom(this.#sources, scope, request.subjectId, request.erasedSoFar ?? {}, progress));
      return { sources, version: at };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { erasedSoFar: erased });
    }
  }

  async fulfil(scope: TenantScope, id: string, input: { readonly actor: ActorRef; readonly summary?: string }): Promise<Fulfilment> {
    const actor = checkActor(input.actor);
    const summary = input.summary === undefined ? undefined : checkText(input.summary, 'summary', 2000);
    const { type } = (await this.#load(scope, id)).request;
    if (type === 'rectification' && summary === undefined) throw invalid('a rectification is completed with a summary of what was corrected');
    // One call carries a request out: of several at once, the one whose claim is stored goes on and the others are refused.
    const loaded = await this.#change(scope, id, (stored) => (this.#unclaimed(stored), { ...stored, fulfilmentClaimedAt: this.#now() }));
    let done: Carried;
    try {
      // Recorded before anything is erased: when the ledger cannot be written, nothing is deleted without a record.
      if (type === 'erasure') await this.#record(scope, 'dsr.fulfilment_started', actor, id, { type });
      done = await this.#carryOut(scope, loaded);
      // The request may have been closed meanwhile, when this call held it for longer than a claim lasts.
      this.#workable((await this.#load(scope, id)).request);
    } catch (error) {
      const code = isPlatformError(error) ? error.code : ErrorCodes.INTERNAL;
      const erased = (error as { erasedSoFar?: Record<string, number> }).erasedSoFar;
      await this.#change(scope, id, ({ fulfilmentClaimedAt: _claim, ...stored }) => stored).catch(() => undefined);
      await this.#record(scope, 'dsr.fulfilment_failed', actor, id, { type, error: code, ...(erased ? { erasedSoFar: erased } : {}) });
      throw error;
    }
    const closedAt = this.#now();
    const closedLate = Date.parse(closedAt) > Date.parse(loaded.request.dueAt);
    const outcome: JsonObject = { sources: done.sources, ...(summary === undefined ? {} : { summary }) };
    await this.#record(scope, 'dsr.completed', actor, id, { type, closedLate, sources: done.sources });
    // Onto the request as it is now: an erasure wrote its progress, and a note may have been added.
    const { request: completed } = await this.#change(scope, id, ({ erasedSoFar: _progress, fulfilmentClaimedAt: _claim, ...stored }) => {
      this.#workable(stored);
      return { ...stored, status: 'completed', outcome, closedAt, closedLate, notes: this.#noted(stored, actor, 'completed') };
    });
    return done.data ? { request: completed, data: done.data } : { request: completed };
  }

  async reject(scope: TenantScope, id: string, input: { readonly reason: string; readonly actor: ActorRef }): Promise<DataSubjectRequest> {
    const actor = checkActor(input.actor);
    const reason = checkText(input.reason, 'reason', 2000);
    const { request, version } = await this.#load(scope, id);
    this.#unclaimed(request);
    const closedAt = this.#now();
    const closedLate = Date.parse(closedAt) > Date.parse(request.dueAt);
    await this.#record(scope, 'dsr.rejected', actor, id, { type: request.type, closedLate });
    return this.#save(scope, { ...request, status: 'rejected', outcome: { rejected: reason }, closedAt, closedLate, notes: this.#noted(request, actor, 'rejected') }, version);
  }

  /** Every stored request that `match` selects, read page by page. */
  async #all(scope: TenantScope, where: Record<string, string>, match: (request: DataSubjectRequest) => boolean): Promise<Loaded[]> {
    const found: Loaded[] = [];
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

  /** Writes that the overdue entry of a request is on the ledger, whatever else changed on the request meanwhile. */
  async #settle(scope: TenantScope, id: string): Promise<DataSubjectRequest> {
    return (await this.#change(scope, id, ({ overdueClaimedAt: _claim, ...rest }) => ({ ...rest, overdueRecorded: true }))).request;
  }

  async sweepOverdue(scope: TenantScope): Promise<readonly DataSubjectRequest[]> {
    const now = this.#clock.now();
    const free = (request: DataSubjectRequest): boolean => request.overdueClaimedAt === undefined || now - Date.parse(request.overdueClaimedAt) >= CLAIM_MS;
    const late = (request: DataSubjectRequest): boolean => request.overdueRecorded !== true && now > Date.parse(request.dueAt) && free(request);
    const due = [...(await this.#all(scope, { status: 'open' }, late)), ...(await this.#all(scope, { status: 'in_progress' }, late))];
    const marked: DataSubjectRequest[] = [];
    for (const { request, version } of due) {
      // Of several sweeps at once, the one whose write goes through records the request; the others leave it alone.
      try {
        await this.#save(scope, { ...request, overdueSince: request.dueAt, overdueClaimedAt: iso(now) }, version);
      } catch (error) {
        if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) continue;
        throw error;
      }
      await this.#record(scope, 'dsr.overdue', SYSTEM, request.id, { type: request.type, dueAt: request.dueAt });
      marked.push(await this.#settle(scope, request.id));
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
