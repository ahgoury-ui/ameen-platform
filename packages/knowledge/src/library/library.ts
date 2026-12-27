/**
 * What staff do with a source: add it, let it be read again, put it to use, take it away. New
 * text and new terms always wait for a second person; the approvals module sees to who that is,
 * and calls `use` here. Taking a source away needs nobody else and works at once.
 */
import { ErrorCodes, isoTimestamp, type ActorRef, type AuditLedgerPort, type Clock, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { Passage } from '../chunk.js';
import { refusal, type GiveWay, type KnowledgeLimits } from '../common.js';
import { assertDecoded } from '../extract/decode.js';
import type { PictureReader } from '../pictures/port.js';
import { FORMATS, isFileFormat, isPictureFormat, type Format } from '../reading/kinds.js';
import { formatOfName } from '../reading/names.js';
import { checkRead, isRecord, passageIn, refusedReading, type DocumentRead, type DocumentReader, type LeftOut } from '../reading/port.js';
import { sameValue as same } from './same.js';
import { ScannedFiles } from './scanned.js';
import type { Content, Shelf } from './shelf.js';
import { checkId, checkTerms, onlyKeys, wrong } from './terms.js';
import { KNOWLEDGE_QUEUE, asJson, audienceOf, isExpired, type ScanFile, type SourceRecord, type Terms, type Version } from './types.js';

export interface LibraryParts {
  readonly storage: StoragePort;
  readonly shelf: Shelf;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Clock;
  readonly limits: KnowledgeLimits;
  /** Who reads the documents. What it gives is checked. */
  readonly reader: DocumentReader;
  /** Who reads pictures, where an operator switched that on. */
  readonly pictures?: PictureReader;
  readonly giveWay?: GiveWay;
  /** Whether addresses are read here at all. */
  readonly addresses: boolean;
}

export interface NewSource {
  readonly id: string;
  readonly terms: unknown;
  /** The content of a file: its text, or its bytes where it is no text. An address is read by the worker. */
  readonly content?: string | Uint8Array;
  /** The source exists and this is its next version. */
  readonly replace: boolean;
  readonly by: ActorRef;
}

/** What is put to a second person. It names the exact version and terms, and what they replace. */
export interface UsePayload {
  readonly source: string;
  readonly version: string;
  readonly terms: Terms;
  readonly passages: number;
  readonly characters: number;
  readonly hiddenParts: number;
  readonly unreadStyles: number;
  /** Left out where there are none, as in what was put forward before they were counted. */
  readonly pictures?: number;
  readonly replaces: string | null;
}

/** A source in use with its text, as a configuration bundle carries it. */
export interface SourceExport {
  readonly id: string;
  readonly terms: Terms;
  readonly format: Format;
  readonly passages: readonly Passage[];
  /** How many parts of the document were left out as hidden: whoever approves the bundle is told, as with the document itself. */
  readonly hiddenParts: number;
  /** How much of its styles could not be read, so that hidden text may be among the passages. */
  readonly unreadStyles: number;
  /** Pictures and pages without text, where there are any. */
  readonly pictures?: number;
  /** What was read from pictures, where anything was. People compared every figure, or it would not be in use. The pictures themselves stay where they are. */
  readonly scanned?: ScannedExport;
}
export interface ScannedExport {
  readonly pages: readonly number[];
  readonly notRead: readonly number[];
  readonly figures: number;
  readonly open: number;
}

export type KnowledgeJob = { readonly task: 'fetch' | 'scan' | 'embed'; readonly source: string };

const empty = (id: string, at: string): SourceRecord => ({ id, state: 'new', active: null, waiting: null, wanted: null, attempt: null, embedded: null, embedding: null, changedAt: at });
/** What a passage takes in a bundle beside its text, so that a tenant within its quota always fits into one. */
const AROUND_PASSAGE = 45;
const sizeOf = (passages: readonly Passage[]): number => passages.reduce((sum, { heading, text }) => sum + heading.length + text.length + AROUND_PASSAGE, 0);

type KeptFile = Pick<ScanFile, 'name' | 'bytes'>;
/** A version or a file that is not needed any more. */
type Gone = Version | KeptFile | null | undefined;
interface Holder {
  readonly id: string;
  readonly active?: Pick<Version, 'scanned'> | null;
  readonly waiting?: Pick<Version, 'scanned'> | null;
  readonly wanted?: { readonly file?: KeptFile } | null;
}
/** What the files take that are kept for these sources. Two versions of one file have it together. */
export function fileBytesOf(records: readonly Holder[]): number {
  const files = new Map<string, number>();
  for (const { id, active, waiting, wanted } of records) {
    for (const scanned of [active?.scanned, waiting?.scanned]) if (scanned?.file) files.set(`${id}/${scanned.file}`, scanned.bytes);
    if (wanted?.file) files.set(`${id}/${wanted.file.name}`, wanted.file.bytes);
  }
  return [...files.values()].reduce((sum, bytes) => sum + bytes, 0);
}

export class Library {
  /** `undefined` where pictures are not read. */
  readonly scans: ScannedFiles | undefined;

  constructor(readonly parts: LibraryParts) {
    this.scans = parts.pictures && parts.pictures.languages.length > 0 ? new ScannedFiles(this, parts.pictures) : undefined;
  }

  now(): string {
    return isoTimestamp(this.parts.clock);
  }

  async note(scope: TenantScope, type: string, actor: ActorRef, source: string, data: JsonObject): Promise<void> {
    await this.parts.ledger.append(scope, { type: `knowledge.${type}`, actor, subject: `knowledge:${source}`, data, occurredAt: this.now() });
  }

  /** `part`: the job goes on where one of the same kind, which is not finished yet, stops. */
  async enqueue(scope: TenantScope, job: KnowledgeJob, part = ''): Promise<void> {
    await this.parts.storage.jobs.enqueue(scope, { queue: KNOWLEDGE_QUEUE, payload: { ...job }, dedupeKey: `${job.task}:${job.source}${part}`, maxAttempts: 3 });
  }

  /** Reads a document and lays its text down. Nobody uses it yet: no record names it. */
  async lay(scope: TenantScope, source: string, input: { readonly text: string | Uint8Array; readonly charset?: string; readonly format: Format; readonly terms: Terms; readonly by: ActorRef }): Promise<Version> {
    const { passages, scans: _scans, ...left } = await this.#read(scope, input);
    // Pages that are pictures and nothing else, where nobody reads them.
    if (passages.length === 0) throw refusedReading('no_text');
    return this.keep(scope, source, input, passages, left);
  }

  async #read(scope: TenantScope, input: { readonly text: string | Uint8Array; readonly charset?: string; readonly format: Format }): Promise<DocumentRead> {
    const { limits: { maxDocumentCharacters, maxSourceCharacters, maxSourcePassages }, reader, giveWay } = this.parts;
    const limits = { maxDocumentCharacters, maxSourceCharacters, maxSourcePassages };
    const { text, format, charset } = input;
    return checkRead(await reader.read(scope, { bytes: typeof text === 'string' ? new TextEncoder().encode(text) : text, format, limits, ...(charset === undefined ? {} : { charset }) }), limits, giveWay);
  }

  /** The text of a file, or, where pages of it are pictures and those are read here, the file kept to be read by the worker. */
  async #take(scope: TenantScope, source: string, input: { readonly text: string | Uint8Array; readonly format: Format; readonly terms: Terms; readonly by: ActorRef }): Promise<Pick<SourceRecord, 'waiting' | 'wanted'> | undefined> {
    const { text, format, terms, by } = input;
    if (!this.scans || typeof text === 'string' || !(format === 'pdf' || isPictureFormat(format))) return undefined;
    const read = format === 'pdf' ? await this.#read(scope, input) : undefined;
    const pages = read ? (read.scans ?? []) : [1];
    if (pages.length === 0) {
      const { passages, ...left } = read as DocumentRead;
      return { waiting: await this.keep(scope, source, input, passages, left), wanted: null };
    }
    return { waiting: null, wanted: { terms, by, file: await this.scans.keep(scope, source, terms, { bytes: text, format, pages, read }) } };
  }

  /** What a file may be: text by its characters and everything else by its bytes, each as its name says. */
  #contentOf(content: string | Uint8Array, format: Format): string | Uint8Array {
    const { maxDocumentCharacters, maxFileBytes } = this.parts.limits;
    if ((typeof content === 'string') === (isFileFormat(format) || isPictureFormat(format))) throw refusal('format_mismatch', 'a PDF, Word, Excel or PowerPoint file and a picture are given as its bytes, and every other kind as its text');
    if (content.length > (typeof content === 'string' ? maxDocumentCharacters : maxFileBytes)) throw refusedReading('too_large');
    try {
      return typeof content === 'string' ? assertDecoded(content) : content;
    } catch {
      throw refusedReading('encoding_broken');
    }
  }

  /** Lays the text of a version down. No record names it yet. */
  async keep(scope: TenantScope, source: string, { format, terms, by }: { readonly format: Format; readonly terms: Terms; readonly by: ActorRef }, passages: readonly Passage[], { pictures, ...left }: LeftOut, { instead = false, file }: { readonly instead?: boolean; readonly file?: KeptFile } = {}): Promise<Version> {
    const content: Content = { title: terms.title, passages };
    const characters = sizeOf(passages);
    const id = this.parts.shelf.nameOf({ ...content, locale: terms.locale, labels: terms.labels });
    await this.fits(scope, source, terms, { id, characters, instead, ...(file ? { file } : {}) });
    await this.parts.shelf.write(scope, source, id, content);
    const at = this.now();
    return { id, terms, format, passages: passages.length, characters, ...left, ...(pictures > 0 ? { pictures } : {}), checkedAt: at, addedAt: at, addedBy: by };
  }

  /** The quotas of a tenant: every version that is in use or waits counts, and so does the one in use beside its own next version, unless that takes its place at once. */
  async fits(scope: TenantScope, source: string, terms: Terms, { id: next, characters, instead, file }: { readonly id?: string; readonly characters: number; readonly instead: boolean; readonly file?: KeptFile }): Promise<void> {
    const { limits, shelf } = this.parts;
    const all = (await shelf.all(scope)).filter(({ state }) => state !== 'withdrawn');
    const others = all.filter(({ id }) => id !== source);
    const own = instead ? undefined : all.find(({ id }) => id === source)?.active;
    if (others.length >= limits.maxSources) throw refusal('quota_sources', `a tenant has up to ${limits.maxSources} sources`);
    const held = [...others.flatMap(({ active, waiting }) => [active, waiting].filter((version) => version !== null)), ...(own && own.id !== next ? [own] : [])];
    if (held.reduce((sum, version) => sum + version.characters, characters) > limits.maxTenantCharacters) throw refusal('quota_characters', `the sources of a tenant hold up to ${limits.maxTenantCharacters} characters together`);
    // Text brings no file, so it is taken also where there is no room for one more.
    if (file && fileBytesOf([...others, ...(own ? [{ id: source, active: own }] : []), { id: source, wanted: { file } }]) > limits.maxTenantFileBytes) throw refusal('quota_bytes', `the files of a tenant that are kept with their pictures take up to ${limits.maxTenantFileBytes} bytes together`);
    if (new Set([...held.map((version) => audienceOf(version.terms.labels)), audienceOf(terms.labels)]).size > limits.maxAudiences) throw refusal('quota_audiences', `the sources of a tenant have up to ${limits.maxAudiences} different sets of labels`);
  }

  #assertAddresses(): void {
    if (!this.parts.addresses) throw refusal('addresses_off', 'web addresses are not read here: save the page and add it as a file, or ask the operator');
  }

  async add(scope: TenantScope, { id, terms: given, content, replace, by }: NewSource): Promise<SourceRecord> {
    checkId(id);
    const terms = checkTerms(given);
    const { shelf, clock } = this.parts;
    if (isExpired(terms.expiresAt, clock.now())) throw refusal('expired', 'the expiry has passed already');
    const before = await shelf.get(scope, id);
    const known = before !== undefined && before.record.state !== 'withdrawn';
    if (known !== replace) throw known ? refusal('exists', 'there is a source of this name already') : refusal('unknown_source', 'there is no source of this name to replace', ErrorCodes.NOT_FOUND);
    if ((terms.origin.kind === 'file') !== (content !== undefined)) throw wrong('a file comes with its content, and an address without');
    const base = known && before ? before.record : empty(id, this.now());
    let record: SourceRecord;
    if (terms.origin.kind === 'url') {
      this.#assertAddresses();
      await this.fits(scope, id, terms, { characters: 0, instead: false });
      record = { ...base, wanted: { terms, by }, attempt: null, changedAt: this.now() };
    } else {
      const format = formatOfName(terms.origin.name, this.scans !== undefined);
      const input = { text: this.#contentOf(content as string | Uint8Array, format), format, terms, by };
      const taken = (await this.#take(scope, id, input)) ?? { waiting: await this.lay(scope, id, input), wanted: null };
      const laid = (over: SourceRecord): SourceRecord => ({ ...over, ...taken, attempt: null, changedAt: this.now() });
      // Reading takes a while, and in it the vectors of the text in use may have been made: that is no reason to refuse. What another person did is.
      if (known) {
        record = await shelf.change(scope, id, (now) => {
          if (now.state === 'withdrawn' || now.active?.id !== base.active?.id || now.waiting?.id !== base.waiting?.id || JSON.stringify(now.wanted) !== JSON.stringify(base.wanted)) throw refusal('changed', 'the source changed while the file was read', ErrorCodes.CONFLICT);
          return laid(now);
        });
      } else record = laid(base);
    }
    if (terms.origin.kind === 'url' || !known) await shelf.put(scope, record, before?.revision ?? 0);
    await this.discard(scope, id, base.waiting, base.wanted?.file);
    await this.note(scope, 'source.added', by, id, { kind: terms.origin.kind, replace, ...(record.waiting ? { version: record.waiting.id } : {}) });
    if (record.wanted) await this.enqueue(scope, { task: record.wanted.file ? 'scan' : 'fetch', source: id });
    return record;
  }

  /** The address is read again soon. Answers stay with the text in use until that is done. */
  async askAgain(scope: TenantScope, id: string, by: ActorRef): Promise<SourceRecord> {
    const { record } = await this.parts.shelf.need(scope, id);
    const terms = record.wanted?.terms ?? record.active?.terms ?? record.waiting?.terms;
    if (record.state === 'withdrawn' || terms?.origin.kind !== 'url') throw refusal('withdrawn', 'only an address that is not withdrawn is read again');
    this.#assertAddresses();
    if (!record.wanted && !record.active) await this.parts.shelf.change(scope, id, (now) => (now.wanted || now.active ? undefined : { ...now, wanted: { terms, by } }));
    await this.note(scope, 'source.refresh_asked', by, id, {});
    await this.enqueue(scope, { task: 'fetch', source: id });
    return record;
  }

  async proposal(scope: TenantScope, id: string): Promise<UsePayload> {
    const { record } = await this.parts.shelf.need(scope, id);
    if (record.state === 'withdrawn' || !record.waiting) throw refusal('not_waiting', 'nothing of this source waits to be put to use');
    const { id: version, terms, passages, characters, hiddenParts, unreadStyles, pictures } = record.waiting;
    return { source: id, version, terms, passages, characters, hiddenParts, unreadStyles, ...(pictures === undefined ? {} : { pictures }), replaces: record.active?.id ?? null };
  }

  /** What was approved is used now, if it still is what waits, over what it was to replace. */
  async use(scope: TenantScope, payload: UsePayload, by: ActorRef): Promise<void> {
    await this.assertUsable(scope, payload);
    const content = await this.parts.shelf.read(scope, payload.source, payload.version);
    if (!content) throw refusal('changed', 'the text that was approved is no longer there', ErrorCodes.CONFLICT);
    let before: Version | null = null;
    await this.parts.shelf.change(scope, payload.source, (record) => {
      this.#assertSame(record, payload);
      before = record.active;
      return { ...record, state: 'active', active: record.waiting, waiting: null, changedAt: this.now() };
    });
    await this.note(scope, 'source.used', by, payload.source, { version: payload.version, replaces: payload.replaces, labels: [...payload.terms.labels] });
    await this.enqueue(scope, { task: 'embed', source: payload.source });
    await this.discard(scope, payload.source, before);
  }

  /** Removes versions that were replaced, and files nobody will read any more. What cannot be removed this moment is no longer found, and the caretaker removes it. */
  async discard(scope: TenantScope, source: string, ...gone: readonly Gone[]): Promise<void> {
    await this.parts.shelf.discard(scope, source, gone.flatMap((one) => (!one ? [] : 'name' in one ? [{ id: one.name, passages: 0 }] : [one]))).catch(() => undefined);
  }

  async assertUsable(scope: TenantScope, payload: UsePayload): Promise<void> {
    this.#assertSame((await this.parts.shelf.need(scope, payload.source)).record, payload);
  }

  /** Also said where the change itself is made: between a look and the change the same file may have been given again. */
  #assertSame({ state, active, waiting }: SourceRecord, payload: UsePayload): void {
    const changed = state === 'withdrawn' || waiting?.id !== payload.version || (active?.id ?? null) !== payload.replaces || !same(waiting.terms, checkTerms(payload.terms));
    if (changed) throw refusal('changed', 'the source is no longer what was put forward', ErrorCodes.CONFLICT);
    assertCompared(waiting);
    if (isExpired(payload.terms.expiresAt, this.parts.clock.now())) throw refusal('expired', 'the source has run out');
  }

  /** From this moment no answer is taken from it, on any node. Its text and vectors are removed. */
  async withdraw(scope: TenantScope, id: string, { by, reason }: { readonly by: ActorRef; readonly reason: string }): Promise<SourceRecord> {
    let gone: readonly Gone[] = [];
    const after = await this.parts.shelf.change(scope, id, (record) => {
      gone = [record.active, record.waiting, record.wanted?.file];
      return record.state === 'withdrawn' ? undefined : { ...empty(id, this.now()), state: 'withdrawn' };
    });
    await this.note(scope, 'source.withdrawn', by, id, { reason: reason.slice(0, 200) });
    await this.discard(scope, id, ...gone);
    return after;
  }

  async exported(scope: TenantScope): Promise<readonly SourceExport[]> {
    const records = (await this.parts.shelf.all(scope)).filter(({ state, active }) => state === 'active' && active !== null);
    const items: SourceExport[] = [];
    for (const { id, active } of records) {
      const { id: version, terms, format, hiddenParts, unreadStyles, pictures, scanned } = active as Version;
      const content = await this.parts.shelf.read(scope, id, version);
      if (!content) throw refusal('changed', 'a source changed while it was read', ErrorCodes.CONFLICT);
      items.push({ id, terms, format, passages: content.passages, hiddenParts, unreadStyles, ...(pictures === undefined ? {} : { pictures }), ...(scanned ? { scanned: { pages: scanned.pages, notRead: scanned.notRead, figures: scanned.figures, open: scanned.open } } : {}) });
    }
    return items;
  }

  /** Checks an exported source whole, as if somebody had written it by hand. */
  checkExport(value: unknown): SourceExport {
    const { id, terms, format, passages, hiddenParts, unreadStyles, pictures = 0, scanned } = onlyKeys(value, 'a source of a bundle', ['id', 'terms', 'format', 'passages', 'hiddenParts', 'unreadStyles', ...['pictures', 'scanned'].filter((name) => isRecord(value) && Object.hasOwn(value, name))]);
    const { maxSourcePassages, maxSourceCharacters } = this.parts.limits;
    if (!(FORMATS as readonly unknown[]).includes(format) || [hiddenParts, unreadStyles, pictures].some((count) => !Number.isSafeInteger(count) || (count as number) < 0)) throw wrong('a source of the bundle is not usable');
    if (!Array.isArray(passages) || passages.length === 0 || passages.length > maxSourcePassages) throw wrong('a source of the bundle has no usable passages');
    let characters = 0;
    const list = passages.map((passage): Passage => {
      const sound = passageIn(passage);
      if (!sound) throw wrong('a passage of the bundle is not usable, or holds characters nobody would see');
      characters += sound.text.length;
      return sound;
    });
    if (characters > maxSourceCharacters) throw refusal('too_large', 'a source of the bundle is too large');
    // What was read from a picture says so, or nobody would know that its figures had to be compared.
    if (list.some(({ certainty }) => certainty !== undefined) !== (scanned !== undefined)) throw wrong('a source of the bundle does not say what of it was read from pictures');
    return { id: checkId(id), terms: checkTerms(terms), format: format as Format, passages: list, hiddenParts: hiddenParts as number, unreadStyles: unreadStyles as number, ...(pictures === 0 ? {} : { pictures: pictures as number }), ...(scanned === undefined ? {} : { scanned: checkScanned(scanned) }) };
  }

  /** Puts a source of a bundle to use. The bundle itself was approved by a second person. An address is read again soon, because a bundle can be old. */
  async restore(scope: TenantScope, value: unknown, by: ActorRef): Promise<void> {
    const { id, terms, format, passages, hiddenParts, unreadStyles, pictures = 0, scanned } = this.checkExport(value);
    const { shelf } = this.parts;
    const before = await shelf.get(scope, id);
    const kept = await this.keep(scope, id, { format, terms, by }, passages, { hiddenParts, unreadStyles, pictures, unseenCharacters: 0 }, { instead: true });
    const base = before?.record ?? empty(id, this.now());
    // Where the very same version is there, its pictures are as well.
    const own = base.active?.id === kept.id ? base.active.scanned : undefined;
    const version: Version = scanned ? { ...kept, scanned: own ?? { file: null, bytes: 0, confirmed: [], struck: [], ...scanned } } : kept;
    if (base.active?.id === version.id && same(base.active.terms, terms) && base.active.hiddenParts === hiddenParts && base.active.unreadStyles === unreadStyles && (base.active.pictures ?? 0) === pictures) return;
    await shelf.put(scope, { ...base, state: 'active', active: version, waiting: null, wanted: null, attempt: null, changedAt: this.now() }, before?.revision ?? 0);
    await this.note(scope, 'source.used', by, id, { version: version.id, replaces: base.active?.id ?? null, labels: [...terms.labels] });
    await this.enqueue(scope, { task: 'embed', source: id });
    if (terms.origin.kind === 'url') await this.enqueue(scope, { task: 'fetch', source: id });
    await this.discard(scope, id, base.active, base.waiting, base.wanted?.file);
  }
}

/** No figure read from a picture is used before a person compared it with the picture (decision 0085). */
export function assertCompared(version: { readonly scanned?: Pick<ScannedExport, 'open'> } | null): void {
  if (version?.scanned && version.scanned.open !== 0) throw refusal('figures_open', `figures read from a picture that nobody compared with it yet: ${version.scanned.open}`, ErrorCodes.CONFLICT);
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function checkScanned(value: unknown): ScannedExport {
  const { pages, notRead, figures, open } = onlyKeys(value, 'what a source says of its pictures', ['pages', 'notRead', 'figures', 'open']);
  const isPages = (list: unknown): list is number[] => Array.isArray(list) && list.length <= 5000 && list.every((page) => isCount(page) && page > 0);
  if (!isPages(pages) || pages.length === 0 || !isPages(notRead) || !isCount(figures) || !isCount(open) || open > figures) throw wrong('what a source of the bundle says of its pictures is not usable');
  assertCompared({ scanned: { open } });
  return { pages, notRead, figures, open };
}

export const payloadOf = (payload: UsePayload): JsonObject => asJson(payload);
