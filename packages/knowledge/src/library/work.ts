/**
 * What the worker does for the library: it reads addresses and makes vectors; and what the
 * caretaker does now and then: it asks again for what is due, makes vectors that are missing, and
 * removes what nothing names any more. Whatever fails here leaves answers as they are.
 */
import { isPlatformError, type ActorRef, type LeasedJob, type ModelPort, type TenantScope } from '@ameen/kernel';
import { refusal, type GiveWay, type MayCallModel } from '../common.js';
import { decodeBytes } from '../extract/decode.js';
import { formatOfType } from '../extract/index.js';
import { collectionOf } from '../search/search.js';
import { weighTheSame } from './weighs.js';
import { sameValue, type KnowledgeJob, type Library } from './library.js';
import { isExpired, audienceOf, vectorId, type Embedded, type SourceRecord, type Terms, type Version } from './types.js';

/**
 * Reads one address for a tenant. The server gives it: it goes through the outbound guard, which
 * refuses addresses inside the platform's network, plain connections and redirects.
 */
export type KnowledgeFetcher = (scope: TenantScope, url: string, limits: { readonly maxBytes: number; readonly timeoutMs: number }) => Promise<{ readonly status: number; readonly contentType: string; readonly body: Uint8Array }>;

export interface WorkParts {
  readonly library: Library;
  readonly model: Pick<ModelPort, 'embed'>;
  readonly fetcher?: KnowledgeFetcher;
  readonly embedTimeoutMs: number;
  readonly mayCallModel: MayCallModel;
  readonly giveWay?: GiveWay;
}

const SYSTEM: ActorRef = { kind: 'system', id: 'knowledge' };
const HOUR = 3_600_000;
const EMBED_AT_ONCE = 32;
/** Addresses of one tenant that are asked for in one round, so that no tenant fills the queue. */
const DUE_AT_ONCE = 20;
/** A text whose record is being written is not swept away. */
const GRACE_MS = HOUR;
const KEEP_WITHDRAWN_MS = 90 * 24 * HOUR;

const reasonOf = (error: unknown): string => {
  if (!isPlatformError(error)) return 'unknown';
  const reason = (error.details as { readonly reason?: unknown } | undefined)?.reason;
  return typeof reason === 'string' && /^[a-z0-9_]{1,40}$/.test(reason) ? reason : error.code;
};

/** When an address is due again: after its interval, and after a failure within the hour. `undefined`: never by itself. */
export function dueAt(record: SourceRecord): number | undefined {
  const { active, wanted, attempt, state } = record;
  if (state === 'withdrawn') return undefined;
  const failed = attempt?.outcome === 'failed' ? Date.parse(attempt.at) + HOUR : undefined;
  if (wanted) return failed ?? 0;
  if (state !== 'active' || active?.terms.origin.kind !== 'url' || active.terms.origin.refreshHours === null) return undefined;
  const last = Math.max(Date.parse(active.checkedAt), attempt && attempt.outcome !== 'failed' ? Date.parse(attempt.at) : 0);
  return Math.max(last + active.terms.origin.refreshHours * HOUR, failed ?? 0);
}

/** A page that changed beyond recognition, such as one that now says it is being maintained, or that may hide more than before, is not used without a person, whatever was agreed. */
const isAlike = (before: Version, after: Version): boolean => after.characters * 2 >= before.characters && after.characters <= before.characters * 2 && after.hiddenParts <= before.hiddenParts && after.unreadStyles <= before.unreadStyles;

/** The record with what an address gave. `sameAs`: the version in use whose figures, times, conditions and refusals are those of the new one; only in its place may the new one be used by itself. */
export function arrived(record: SourceRecord, version: Version, asked: Terms, at: string, sameAs?: string): SourceRecord | undefined {
  if (record.state === 'withdrawn') return undefined;
  if (record.wanted) {
    if (!sameValue(record.wanted.terms, asked)) return undefined;
    return { ...record, wanted: null, waiting: version, attempt: { at, outcome: 'changed' }, changedAt: at };
  }
  const { active, waiting } = record;
  if (!active || !sameValue(active.terms, asked)) return undefined;
  const ownWaiting = waiting !== null && sameValue(waiting.terms, asked);
  if (active.id === version.id) return { ...record, active: { ...active, checkedAt: at }, waiting: ownWaiting ? null : waiting, attempt: { at, outcome: 'unchanged' } };
  const changed: SourceRecord = { ...record, attempt: { at, outcome: 'changed' }, changedAt: at };
  if (asked.origin.kind === 'url' && asked.origin.onChange === 'use' && active.id === sameAs && isAlike(active, version)) return { ...changed, active: version, waiting: ownWaiting ? null : waiting };
  // New terms that wait are a person's work: they are not pushed aside.
  return waiting === null || ownWaiting ? { ...changed, waiting: version } : { ...record, attempt: { at, outcome: 'changed' } };
}

export class KnowledgeWork {
  constructor(private readonly parts: WorkParts) {}

  /** Does one job of the knowledge queue. What a tenant can mend is kept with the source; only what is worth another try is thrown. */
  async handle(scope: TenantScope, job: LeasedJob): Promise<void> {
    const { task, source } = job.payload as unknown as KnowledgeJob;
    if (task === 'fetch') await this.fetch(scope, source);
    else if (task === 'embed') await this.embed(scope, source);
    await this.parts.library.parts.storage.jobs.complete(scope, job);
  }

  async fetch(scope: TenantScope, id: string): Promise<void> {
    const { library } = this.parts;
    const { shelf } = library.parts;
    // Other terms may be asked for while an address is read: those are then read as well.
    for (let tries = 0; tries < 3; tries += 1) {
      const record = (await shelf.get(scope, id))?.record;
      const terms = record?.wanted?.terms ?? record?.active?.terms;
      if (!record || !terms || record.state === 'withdrawn' || terms.origin.kind !== 'url') return;
      let version: Version;
      try {
        version = await this.#read(scope, id, terms, record.wanted?.by ?? SYSTEM);
      } catch (error) {
        const reason = reasonOf(error);
        await shelf.change(scope, id, (now) => (now.state === 'withdrawn' ? undefined : { ...now, attempt: { at: library.now(), outcome: 'failed', reason } }));
        await library.note(scope, 'source.fetch_failed', SYSTEM, id, { reason });
        return;
      }
      const usedBefore = record.active?.id;
      const sameAs = await this.#weighsAs(scope, id, record.active, version);
      let taken = false;
      const after = await shelf.change(scope, id, (now) => ((next) => ((taken = next !== undefined), next))(arrived(now, version, terms, library.now(), sameAs)));
      if (!taken) continue;
      if (after.active?.id === version.id && usedBefore !== version.id) {
        await library.note(scope, 'source.used', SYSTEM, id, { version: version.id, replaces: usedBefore ?? null, labels: [...terms.labels] });
        await library.enqueue(scope, { task: 'embed', source: id });
      } else if (after.waiting?.id === version.id) await library.note(scope, 'source.fetched', SYSTEM, id, { version: version.id });
      await library.discard(scope, id, record.active, record.waiting);
      return;
    }
  }

  /** The version in use, when the new one tells nothing else that weighs. */
  async #weighsAs(scope: TenantScope, id: string, active: Version | null, next: Version): Promise<string | undefined> {
    if (active?.terms.origin.kind !== 'url' || active.terms.origin.onChange !== 'use') return undefined;
    const { shelf } = this.parts.library.parts;
    const [before, after] = [await shelf.read(scope, id, active.id), await shelf.read(scope, id, next.id)];
    return before && after && weighTheSame(before.passages, after.passages) ? active.id : undefined;
  }

  async #read(scope: TenantScope, id: string, terms: Terms, by: ActorRef): Promise<Version> {
    const { library, fetcher } = this.parts;
    const { limits } = library.parts;
    if (terms.origin.kind !== 'url' || !fetcher) throw refusal('address_refused', 'addresses are not read here');
    const { status, contentType, body } = await fetcher(scope, terms.origin.url, { maxBytes: limits.maxFetchBytes, timeoutMs: limits.fetchTimeoutMs });
    if (status !== 200) throw refusal('http_status', `the address answered ${status}`);
    const { format, charset } = formatOfType(contentType);
    return library.lay(scope, id, { text: decodeBytes(body, charset), format, terms, by });
  }

  /**
   * Makes the vectors of the version in use. They are searched only when all are there, because
   * the record is what names their collection. Until then, and when a model is refused or out of
   * budget, words alone find the passages; so a change of the model leaves no gap either.
   */
  async embed(scope: TenantScope, id: string): Promise<void> {
    const { library } = this.parts;
    const { shelf } = library.parts;
    const record = (await shelf.get(scope, id))?.record;
    const version = record?.active;
    if (!record || !version || record.state !== 'active') return;
    // In safe mode and when stopped no document goes to a model. The caretaker asks again when that is over.
    if (!(await this.parts.mayCallModel(scope))) return;
    const content = await shelf.read(scope, id, version.id);
    if (!content) return;
    const mark = { source: id, version: version.id };
    await shelf.markIndexing(scope, mark, version.passages, library.now());
    let embedded: Embedded;
    try {
      embedded = await this.#vectors(scope, id, version, content.passages.map(({ heading, text }) => `${content.title}${heading === '' ? '' : ` › ${heading}`}\n${text}`));
    } catch (error) {
      const reason = reasonOf(error);
      await shelf.change(scope, id, (now) => (now.active?.id === version.id ? { ...now, embedding: { at: library.now(), reason } } : undefined));
      // What was made so far belongs to nothing. A complete set of another model, if there is one, is still searched.
      await shelf.settleIndexing(scope, mark, version.passages);
      return;
    }
    await shelf.change(scope, id, (now) => (now.active?.id === version.id ? { ...now, embedded, embedding: null } : undefined));
    // Withdrawn or replaced meanwhile, or made before by another model: only what the record names stays.
    await shelf.settleIndexing(scope, mark, version.passages);
  }

  async #vectors(scope: TenantScope, id: string, version: Version, texts: readonly string[]): Promise<Embedded> {
    const { library, model, embedTimeoutMs } = this.parts;
    const { shelf, storage } = library.parts;
    const audience = audienceOf(version.terms.labels);
    let made: Embedded | undefined;
    for (let from = 0; from < texts.length; from += EMBED_AT_ONCE) {
      const { vectors, route } = await model.embed(scope, { texts: texts.slice(from, from + EMBED_AT_ONCE), timeoutMs: embedTimeoutMs });
      const collection = collectionOf((value) => shelf.nameOf(value), route.modelRef, vectors[0]?.length ?? 0);
      if (made && made.collection !== collection) throw refusal('changed', 'the model changed while vectors were made');
      made = { version: version.id, collection, model: route.modelRef };
      await storage.vectors.upsert(scope, collection, vectors.map((vector, index) => ({ id: vectorId(id, version.id, from + index), vector, metadata: { audience } })));
    }
    if (!made) throw refusal('no_text', 'there is nothing to make vectors of');
    return made;
  }

  /** One look at a tenant's sources. */
  async tend(scope: TenantScope): Promise<void> {
    const { library } = this.parts;
    const { shelf, clock } = library.parts;
    const now = clock.now();
    const records = await shelf.all(scope);
    if (records.length === 0) return;
    const due = records.flatMap((record) => ((at) => (at !== undefined && at <= now && !isExpired((record.wanted?.terms ?? record.active?.terms)?.expiresAt ?? null, now) ? [{ id: record.id, at }] : []))(dueAt(record)));
    for (const { id } of due.sort((a, b) => a.at - b.at).slice(0, DUE_AT_ONCE)) await library.enqueue(scope, { task: 'fetch', source: id });
    const mayEmbed = await this.parts.mayCallModel(scope);
    for (const { id, state, active, embedded, embedding } of mayEmbed ? records : []) {
      if (state !== 'active' || !active || embedded?.version === active.id || (embedding && Date.parse(embedding.at) + HOUR > now)) continue;
      await library.enqueue(scope, { task: 'embed', source: id });
    }
    await shelf.sweep(scope, now, GRACE_MS);
    await shelf.sweepIndexing(scope, now, GRACE_MS);
    for (const { id, state, changedAt } of records) {
      if (state !== 'withdrawn' || Date.parse(changedAt) + KEEP_WITHDRAWN_MS > now) continue;
      const found = await shelf.get(scope, id);
      if (found?.record.state === 'withdrawn') await shelf.forgetRecord(scope, id, found.revision).catch(() => undefined);
    }
  }
}
