/**
 * Knowledge: a tenant's documents, found for a question and cited, and answers approved in
 * advance. It reaches models through the model port, addresses through a fetcher the server
 * gives, and data only through the tenant's storage. See docs/guides/knowledge.md.
 */
import { cryptoRegistry, type AuditLedgerPort, type Clock, type CryptoRegistry, type KnowledgePort, type LeasedJob, type ModelPort, type StoragePort, type TelemetryPort, type TenantScope } from '@ameen/kernel';
import { DEFAULT_KNOWLEDGE_LIMITS, type GiveWay, type KnowledgeLimits, type MayCallModel, type WordsOf } from './common.js';
import { Answers } from './library/answers.js';
import type { DocumentReader } from './reading/port.js';
import { Library } from './library/library.js';
import type { PictureReader } from './pictures/port.js';
import { Shelf } from './library/shelf.js';
import { KnowledgeWork, type KnowledgeFetcher } from './library/work.js';
import type { Nearness } from './search/rank.js';
import { Search } from './search/search.js';
import { Segments } from './search/segment.js';
import { watchSearch } from './watching.js';

export interface KnowledgeOptions {
  readonly storage: StoragePort;
  readonly model: Pick<ModelPort, 'embed'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Clock;
  readonly crypto?: CryptoRegistry;
  /** Without one no address is read. */
  readonly fetcher?: KnowledgeFetcher;
  readonly limits?: Partial<KnowledgeLimits>;
  /** What nearness is worth for an embedding model, measured with it. A model that is not named here only decides between passages that fit equally well by their words. */
  readonly nearness?: Readonly<Record<string, Nearness>>;
  readonly questionTimeoutMs?: number;
  readonly embedTimeoutMs?: number;
  readonly giveWay?: GiveWay;
  /** Who reads the documents: the server's, in a process of its own, or `createTextReader` for texts one wrote oneself. */
  readonly reader: DocumentReader;
  /** Who reads pictures and scanned pages: the server's, in another process. Without one, or without a language, they are refused. */
  readonly pictures?: PictureReader;
  /** Asked before every call to a model, for a question and for a document. Where it says no, words alone find the passages, and vectors are made later. */
  readonly mayCallModel?: MayCallModel;
  /** Asked for every question. Beside these there are general words of English and Arabic. */
  readonly wordsOf?: WordsOf;
  readonly telemetry?: TelemetryPort;
}

export interface Knowledge extends KnowledgePort {
  readonly library: Library;
  readonly answers: Answers;
  readonly limits: KnowledgeLimits;
  /** Does a job of `KNOWLEDGE_QUEUE`. */
  handle(scope: TenantScope, job: LeasedJob): Promise<void>;
  /** Asks again for what is due and removes what is not named any more. */
  tend(scope: TenantScope): Promise<void>;
}

export function createKnowledge(options: KnowledgeOptions): Knowledge {
  const { storage, model, ledger, clock, crypto = cryptoRegistry, fetcher, reader, pictures, giveWay, nearness = {}, questionTimeoutMs = 5000, embedTimeoutMs = 30_000, mayCallModel = async () => true, wordsOf = async () => [] } = options;
  for (const { none, full } of Object.values(nearness)) if (!(none >= 0 && none < full && full <= 1)) throw new RangeError('what nearness is worth goes from none to full, between 0 and 1');
  const limits = { ...DEFAULT_KNOWLEDGE_LIMITS, ...options.limits };
  const shelf = new Shelf(storage, crypto);
  const library = new Library({ storage, shelf, ledger, clock, limits, addresses: fetcher !== undefined, reader, ...(pictures ? { pictures } : {}), ...(giveWay ? { giveWay } : {}) });
  const answers = new Answers(storage, library);
  const work = new KnowledgeWork({ library, model, embedTimeoutMs, mayCallModel, ...(giveWay ? { giveWay } : {}), ...(fetcher ? { fetcher } : {}) });
  const search = new Search({
    storage, shelf, model, clock, nearness, mayCallModel, wordsOf, ...(giveWay ? { giveWay } : {}), embedTimeoutMs: questionTimeoutMs, crypto: { nameOf: (value) => shelf.nameOf(value) },
    segments: new Segments(limits.maxCachedCharacters, () => clock.now(), giveWay),
    onOtherModel: async (scope, sources) => {
      for (const source of sources) await library.enqueue(scope, { task: 'embed', source });
    },
  });
  return Object.freeze({
    library, answers, limits,
    retrieve: (scope, query) => watchSearch(options.telemetry, 'passages', { 'gen_ai.retrieval.top_k': query.topK }, () => search.retrieve(scope, query), (found) => found.length),
    covers: (scope, labels) => search.covers(scope, labels),
    approvedAnswer: (scope, question) => watchSearch(options.telemetry, 'approved_answer', {}, () => answers.find(scope, question), (found) => (found ? 1 : 0)),
    handle: (scope, job) => work.handle(scope, job),
    tend: (scope) => work.tend(scope),
  } satisfies Knowledge);
}

export { DEFAULT_KNOWLEDGE_LIMITS, type KnowledgeLimits, type MayCallModel, type WordsOf } from './common.js';
export type { Passage } from './chunk.js';
export { sentencesOf } from './text/sentences.js';
export { FORMATS, isFileFormat, type FileFormat, type Format } from './reading/kinds.js';
export { checkRead, readerBusy, readerUnavailable, refusedReading, type DocumentRead, type DocumentReader, type ReadLimits, type ReadRequest } from './reading/port.js';
export { READER_ENTRY, READER_FILES } from './reading/entry.js';
export { createTextReader } from './reading/here.js';
export type { AnswerPayload, AnswerRecord, AnswerState, AnswerValue } from './library/answers.js';
export { assertCompared, fileBytesOf, payloadOf, type KnowledgeJob, type SourceExport, type UsePayload } from './library/library.js';
export { SCAN_PAGE_BYTES, type Look } from './library/scanned.js';
export type { FigureSeen, GapSeen, Marks } from './pictures/text.js';
export { checkTerms } from './library/terms.js';
export { KNOWLEDGE_QUEUE, isExpired, type SourceRecord, type Scanned, type Terms, type Version } from './library/types.js';
export { dueAt, type KnowledgeFetcher } from './library/work.js';
export type { Nearness } from './search/rank.js';
export { foldText, foldWord, foldedWords, termsOf } from './text/words.js';
export { questionKey } from './text/question.js';
export { PICTURE_ENTRY, PICTURE_FILES, MOST_SCAN_BYTES, checkScan, type PictureReader } from './pictures/port.js';
export { PICTURE_LANGUAGES, type PictureLanguage, type Scan, type ScannedLine } from './pictures/scan.js';
export { PICTURE_MODELS, isModelFile, type ModelFile } from './pictures/models.js';
