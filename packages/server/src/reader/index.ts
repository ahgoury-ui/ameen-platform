/**
 * Reads the documents of all tenants, each in a process of its own (decision 0081). A document may
 * be written to never end, to fill the memory or to bring its reader down: then that process is
 * gone, the staff are told why their document is not read, and nobody else noticed.
 */
import { ErrorCodes, PlatformError, type TenantScope } from '@ameen/kernel';
import { READER_ENTRY, READER_FILES, readerBusy, readerUnavailable, refusedReading, type DocumentReader, type ReadLimits } from '@ameen/knowledge';
import type { Log } from '../log.js';
import { elsewhere } from './elsewhere.js';
import { here, type Program, type Running, type Start } from './process.js';
import { Turns, type TurnLimits } from './turns.js';

/** What the operator may set. */
export interface ReadingSettings {
  /** Documents read at the same time by one server process. */
  readonly atOnce: number;
  readonly timeoutMs: number;
  /** What one reading process may hold. */
  readonly memoryMb: number;
}
export const DEFAULT_READING: ReadingSettings = Object.freeze({ atOnce: 2, timeoutMs: 30_000, memoryMb: 512 });

export interface ProcessReader extends DocumentReader {
  /** Ends what is being read and takes nothing more. Settles when no process is left. */
  close(): Promise<void>;
  /** How many processes there are at this moment. */
  running(): number;
}

export interface ProcessReaderOptions {
  readonly settings?: Partial<ReadingSettings>;
  readonly log: Log;
  /** The socket of the reader in a closed place. Where it is named, no document is read by a process of this server. */
  readonly socket?: string;
  /** For tests, in place of the reader. */
  readonly program?: Program;
  readonly turns?: Partial<TurnLimits>;
}

/** A passage at its longest, with its headings, its place and what JSON puts around them, each character of up to three bytes. */
const LONGEST_PASSAGE = 3 * 1100;
/** Whoever waits holds his file in memory, up to 4 MB: so all together hold 64 MB at most. */
const WAITING = { waitingPerTenant: 4, waiting: 16, waitMs: 60_000 };

const stopping = (): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, 'knowledge: the server is stopping', { details: { reason: 'stopping' } });

/** Has a program run once for each document, a few at a time, tenants in turn. */
export interface Runs {
  run(scope: TenantScope, what: string, told: object, bytes: Uint8Array, maxAnswerBytes: number): Promise<unknown>;
  hasRoom(scope: TenantScope): boolean;
  /** Ends what is being read and takes nothing more. Settles when no process is left. */
  close(): Promise<void>;
  /** How many processes there are at this moment. */
  running(): number;
}

export function createRuns(start: Start, { atOnce, timeoutMs, memoryMb }: ReadingSettings, log: Log, given: Partial<TurnLimits> = {}): Runs {
  let closed = false;
  const turns = new Turns({ atOnce, ...WAITING, ...given }, () => (closed ? stopping() : readerBusy()));
  const all = new Set<Running>();
  return Object.freeze({
    async run(scope, what, told, bytes, maxAnswerBytes) {
      const done = await turns.take(scope.tenantId);
      const began = performance.now();
      let running: Running;
      try {
        running = start({ timeoutMs, memoryMb, maxAnswerBytes }, { ...told, size: bytes.length, maxMemory: memoryMb * 1024 * 1024 }, bytes);
      } catch (error) {
        done();
        log('error', 'knowledge.reader.ended', { how: 'no_start', format: what, bytes: bytes.length, code: String((error as { readonly code?: unknown }).code) });
        throw readerUnavailable();
      }
      all.add(running);
      // The next one begins when this process is gone, and not when it has answered.
      void running.gone.then(() => (all.delete(running), done()));
      const outcome = await running.outcome;
      if ('answer' in outcome) return outcome.answer;
      if (outcome.ended === 'closed') throw stopping();
      // Neither the document nor the tenant is named: the staff see at the source what went wrong.
      log('warn', 'knowledge.reader.ended', { how: outcome.ended, format: what, bytes: bytes.length, ms: Math.round(performance.now() - began), exit: outcome.code });
      // That it did not begin, or spoke no word of ours, says nothing about the document.
      if (outcome.ended === 'no_start' || outcome.ended === 'nonsense') throw readerUnavailable();
      throw refusedReading(outcome.ended === 'timeout' ? 'reading_too_long' : 'reading_failed');
    },
    hasRoom: (scope) => turns.hasRoom(scope.tenantId),
    async close() {
      closed = true;
      turns.close();
      const left = [...all];
      for (const running of left) running.end();
      await Promise.all(left.map(({ gone }) => gone));
    },
    running: () => all.size,
  } satisfies Runs);
}

export function createProcessReader({ settings = {}, log, socket, program = { entry: READER_ENTRY, files: READER_FILES }, turns }: ProcessReaderOptions): ProcessReader {
  const { run, ...rest } = createRuns(socket === undefined ? here(program) : elsewhere(socket, 'document'), { ...DEFAULT_READING, ...settings }, log, turns);
  const maxAnswerBytes = ({ maxSourcePassages }: ReadLimits): number => 4096 + maxSourcePassages * LONGEST_PASSAGE;
  return Object.freeze({ read: (scope, { bytes, ...request }) => run(scope, request.format, request, bytes, maxAnswerBytes(request.limits)), ...rest } satisfies ProcessReader);
}
