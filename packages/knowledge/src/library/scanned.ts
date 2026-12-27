/**
 * Files whose pages are pictures (decision 0085): they are kept, read page by page by the worker,
 * and what was read waits with every figure open until a person has compared it with the picture.
 * What is kept lies in the tenant's own store and goes with the last version that needs it.
 */
import { ErrorCodes, isPlatformError, type ActorRef, type TenantScope } from '@ameen/kernel';
import type { Passage } from '../chunk.js';
import { refusal } from '../common.js';
import { checkScan, type PictureReader } from '../pictures/port.js';
import { pngOf } from '../pictures/shown.js';
import { goingOn, textOf, type Marks, type PageScan } from '../pictures/text.js';
import type { Format } from '../reading/kinds.js';
import { refusedReading, type DocumentRead, type LeftOut } from '../reading/port.js';
import { isReadReason, type ReadReason } from '../reading/refused.js';
import type { Library } from './library.js';
import { sameValue } from './same.js';
import type { ScanFile, Scanned, SourceRecord, Terms, Version } from './types.js';

/** What one page gave: what stands on it, or why it is not read. */
type PageKept = PageScan | { readonly page: number; readonly refused: ReadReason };

/** Reasons that lie in one page. The others of its document are read all the same, and whoever approves is told of it. */
const OF_THE_PAGE: readonly ReadReason[] = ['no_text', 'picture_unclear', 'picture_turned', 'picture_language', 'picture_form', 'picture_too_large', 'picture_too_full'];
/** After this long the rest is left to another job, so that a lease never runs out over a long document. */
const AT_ONCE_MS = 3 * 60_000;
/** Room for a page that is still to be read: those that were measured took up to 171 KiB, and what was read of them comes to it. */
export const SCAN_PAGE_BYTES = 512 * 1024;
const bytesIn = (value: object): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const json = <T>(bytes: Uint8Array): T => JSON.parse(new TextDecoder().decode(bytes)) as T;

const reasonOf = (error: unknown): ReadReason | undefined => {
  const reason = isPlatformError(error) ? error.details?.['reason'] : undefined;
  return isReadReason(reason) ? reason : undefined;
};

export interface Look {
  readonly version: string;
  /** Each figure by its number, with what the person saw there. */
  readonly right: readonly { readonly id: string; readonly text: string }[];
  readonly wrong: readonly { readonly id: string; readonly text: string }[];
  readonly by: ActorRef;
}

export class ScannedFiles {
  constructor(private readonly library: Library, readonly reader: PictureReader) {}

  /** Lays the file down with the text it has, if there is room for it and its pages, and says what is to be read. */
  async keep(scope: TenantScope, source: string, terms: Terms, input: { readonly bytes: Uint8Array; readonly format: Format; readonly pages: readonly number[]; readonly read: DocumentRead | undefined }): Promise<ScanFile> {
    const { shelf, limits } = this.library.parts;
    const { bytes, format, pages, read } = input;
    if (pages.length > limits.maxScannedPages) throw refusedReading('too_many_scans');
    // The same file read for other languages is read again.
    const name = `file-${shelf.nameOf({ of: shelf.nameOfBytes(bytes), languages: [...this.reader.languages].sort() })}`;
    const text = bytesIn(read ?? { passages: [], hiddenParts: 0, unreadStyles: 0, unseenCharacters: 0, pictures: 1 });
    const file = { name, bytes: bytes.length + text.length + pages.length * SCAN_PAGE_BYTES, format, pages };
    await this.library.fits(scope, source, terms, { characters: 0, instead: false, file });
    await shelf.writePart(scope, source, name, 'original', bytes);
    await shelf.writePart(scope, source, name, 'text', text);
    return file;
  }

  async #page(scope: TenantScope, source: string, { name, format, pages }: Omit<ScanFile, 'bytes'>, page: number): Promise<PageKept> {
    const { shelf } = this.library.parts;
    const kept = await shelf.readPart(scope, source, name, `page-${page}`);
    if (kept) return json<PageKept>(kept);
    const original = await shelf.readPart(scope, source, name, 'original');
    if (!original) throw refusal('changed', 'the file is no longer there', ErrorCodes.CONFLICT);
    let found: PageKept;
    try {
      const { shown, ...scan } = checkScan(await this.reader.read(scope, original, format === 'pdf' ? page : undefined));
      await shelf.writePart(scope, source, name, `shown-${page}`, await pngOf(shown));
      found = { page, ...scan };
    } catch (error) {
      const reason = reasonOf(error);
      if (!reason || !OF_THE_PAGE.includes(reason) || (format !== 'pdf' && pages.length === 1)) throw error;
      found = { page, refused: reason };
    }
    await shelf.writePart(scope, source, name, `page-${page}`, found);
    return found;
  }

  /** Reads what is left to read of a file. `undefined`: there is more, and another job goes on. */
  async read(scope: TenantScope, source: string, { wanted }: SourceRecord): Promise<Version | undefined> {
    const { terms, by, file } = wanted as NonNullable<SourceRecord['wanted']>;
    const { clock } = this.library.parts;
    const began = clock.now();
    for (const page of (file as ScanFile).pages) {
      if (clock.now() - began > AT_ONCE_MS) return undefined;
      await this.#page(scope, source, file as ScanFile, page);
    }
    return this.#version(scope, source, { ...(file as ScanFile), terms, by }, { confirmed: [], struck: [] });
  }

  /** All that is kept of a file, put together. The same file and the same wrong figures always give the same text. */
  async #put(scope: TenantScope, source: string, { name, format, pages }: Omit<ScanFile, 'bytes'>, struck: readonly string[]): Promise<{ readonly passages: readonly Passage[]; readonly marks: Marks; readonly left: LeftOut; readonly read: readonly number[]; readonly notRead: readonly number[] }> {
    const { shelf, limits } = this.library.parts;
    const text = await shelf.readPart(scope, source, name, 'text');
    if (!text) throw refusal('changed', 'the file is no longer there', ErrorCodes.CONFLICT);
    const { passages: written, scans: _scans, ...left } = json<DocumentRead>(text);
    const kept: PageKept[] = [];
    for (const page of pages) kept.push(await this.#page(scope, source, { name, format, pages }, page));
    const sound = kept.filter((one): one is PageScan => !('refused' in one));
    const { passages: seen, marks } = textOf(sound, new Set(struck), format === 'pdf');
    const pageOf = ({ place }: Passage): number => place?.number ?? 0;
    const passages = goingOn([...written, ...seen].sort((a, b) => pageOf(a) - pageOf(b)), pages);
    if (passages.length === 0) throw refusedReading(kept.find((one) => 'refused' in one)?.refused ?? 'picture_unclear');
    if (passages.length > limits.maxSourcePassages) throw refusedReading('too_many_passages');
    if (passages.reduce((sum, { text: said }) => sum + said.length, 0) > limits.maxSourceCharacters) throw refusedReading('too_large');
    return { passages, marks, left: { ...left, pictures: Math.max(0, left.pictures - sound.length) }, read: sound.map(({ page }) => page), notRead: kept.filter((one) => 'refused' in one).map(({ page }) => page) };
  }

  async #version(scope: TenantScope, source: string, { terms, by, ...file }: Omit<ScanFile, 'bytes'> & Pick<NonNullable<SourceRecord['wanted']>, 'terms' | 'by'>, { confirmed, struck }: Pick<Scanned, 'confirmed' | 'struck'>): Promise<Version> {
    const { passages, marks, left, read, notRead } = await this.#put(scope, source, file, struck);
    const known = new Set(marks.figures.map(({ id }) => id));
    const right = confirmed.filter((id) => known.has(id));
    const [shelf, said] = [this.library.parts.shelf, bytesIn(marks)];
    const bytes = said.length + await shelf.bytesOf(scope, source, file.name);
    const version = await this.library.keep(scope, source, { format: file.format, terms, by }, passages, left, { file: { name: file.name, bytes } });
    await shelf.writePart(scope, source, version.id, 'marks', said);
    return { ...version, scanned: { file: file.name, bytes, pages: read, notRead, figures: marks.figures.length, open: marks.figures.length - right.length, confirmed: right, struck } };
  }

  /** What a person has to compare: nothing for a version that has no pictures, or came with a bundle. */
  async marks(scope: TenantScope, source: string, { id, scanned }: Version): Promise<Marks | undefined> {
    const bytes = scanned?.file ? await this.library.parts.shelf.readPart(scope, source, id, 'marks') : undefined;
    return bytes && json<Marks>(bytes);
  }

  /** The page as it was read, as a PNG of our own making. */
  async page(scope: TenantScope, source: string, { scanned }: Version, page: number): Promise<Uint8Array | undefined> {
    return scanned?.file && scanned.pages.includes(page) ? this.library.parts.shelf.readPart(scope, source, scanned.file, `shown-${page}`) : undefined;
  }

  async original(scope: TenantScope, source: string, { scanned }: Version): Promise<Uint8Array | undefined> {
    return scanned?.file ? this.library.parts.shelf.readPart(scope, source, scanned.file, 'original') : undefined;
  }

  /**
   * Notes what a person found when comparing figures with the picture. It counts only for the very
   * figure they saw. One that is wrong becomes a gap: the text is then another version, in which what
   * was found to be right stays so.
   */
  async compared(scope: TenantScope, source: string, { version: id, right, wrong, by }: Look): Promise<SourceRecord> {
    const { shelf } = this.library.parts;
    const { record } = await shelf.need(scope, source);
    const before = record.waiting;
    const marks = before?.id === id ? await this.marks(scope, source, before) : undefined;
    if (record.state === 'withdrawn' || !before?.scanned?.file || !marks) throw refusal('changed', 'the source is no longer what was looked at', ErrorCodes.CONFLICT);
    const said = [...right, ...wrong];
    const seen = new Map(marks.figures.map((figure) => [figure.id, figure.text]));
    if (said.length === 0 || new Set(said.map((one) => one.id)).size !== said.length || said.some((one) => seen.get(one.id) !== one.text)) throw refusal('field', 'name each figure once, by its number and as it was read');
    const { scanned } = before;
    const looked = {
      confirmed: [...new Set([...scanned.confirmed, ...right.map((one) => one.id)])].filter((one) => !wrong.some((other) => other.id === one)).sort(),
      struck: [...new Set([...scanned.struck, ...wrong.map((one) => one.id)])].sort(),
    };
    const file = { name: scanned.file as string, format: before.format, pages: [...scanned.pages, ...scanned.notRead].sort((a, b) => a - b) };
    const next: Version = wrong.length === 0
      ? { ...before, scanned: { ...scanned, confirmed: looked.confirmed, open: scanned.figures - looked.confirmed.length } }
      : { ...await this.#version(scope, source, { ...file, terms: before.terms, by: before.addedBy }, looked), checkedAt: before.checkedAt, addedAt: before.addedAt };
    const after = await shelf.change(scope, source, (now) => {
      // Somebody else was faster: what they found must not be lost, so this one looks again.
      if (now.state === 'withdrawn' || !sameValue(now.waiting, before)) throw refusal('changed', 'somebody else compared figures of this source at the same time. Look again', ErrorCodes.CONFLICT);
      return { ...now, waiting: next, changedAt: this.library.now() };
    });
    await this.library.note(scope, 'source.figures_compared', by, source, { version: id, right: right.map((one) => one.id), wrong: wrong.map((one) => one.id), open: next.scanned?.open ?? 0, ...(next.id === id ? {} : { next: next.id }) });
    if (next.id !== id) await this.library.discard(scope, source, before);
    return after;
  }
}
