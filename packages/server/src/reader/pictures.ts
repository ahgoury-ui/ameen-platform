/**
 * Has pictures read, each in a process of its own, with a program that does nothing else (decision
 * 0085). One at a time on a node: a page takes a processor for some twenty seconds.
 */
import { join, resolve } from 'node:path';
import { PlatformError, type AuditLedgerPort, type Clock, type TenantScope } from '@ameen/kernel';
import { MOST_SCAN_BYTES, PICTURE_ENTRY, PICTURE_FILES, PICTURE_MODELS, checkScan, type PictureLanguage, type PictureReader } from '@ameen/knowledge';
import type { Log } from '../log.js';
import { createRuns, type ReadingSettings, type Runs } from './index.js';
import { elsewhere } from './elsewhere.js';
import { here, type Program } from './process.js';
import type { TurnLimits } from './turns.js';

export const DEFAULT_PICTURE_READING: ReadingSettings = Object.freeze({ atOnce: 1, timeoutMs: 90_000, memoryMb: 1024 });
/** What a waiting picture waits for can take long by itself. */
const WAIT_MS = 300_000;

export interface PictureReaderOptions {
  readonly languages: readonly PictureLanguage[];
  /** Where the operator had the files put that pictures are read with. A reader in a closed place has them, and knows by itself where. */
  readonly models: string;
  /** The socket of that reader. */
  readonly socket?: string;
  readonly settings?: Partial<ReadingSettings>;
  readonly log: Log;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly clock: Pick<Clock, 'now'>;
  /** For tests, in place of the reader. */
  readonly program?: Program;
  readonly turns?: Partial<TurnLimits>;
}
export type ProcessPictureReader = PictureReader & Omit<Runs, 'run'>;

/** The reader says so when its own files are not there or not the right ones. That is the operator's to mend, and a tenant's record says why a picture of his was refused. */
const OWN_FAULTS: readonly unknown[] = ['models_missing', 'models_changed'];

/** Why it is refused, once the answer has been found to be one. What only looks like a refusal is none. */
function refusalOf(answer: unknown): unknown {
  try {
    checkScan(answer);
  } catch (error) {
    return error instanceof PlatformError ? error.details?.['reason'] : undefined;
  }
  return undefined;
}

/** Those files alone, not what else the operator may have beside them. */
const modelFiles = (models: string): string[] => Object.values(PICTURE_MODELS).map(({ name }) => join(models, name));

/** Reads pictures with the files of this directory. */
export const pictureProgram = (models: string): Program => ({ entry: PICTURE_ENTRY, files: [...PICTURE_FILES, ...modelFiles(resolve(models))] });

export function createPictureReader({ languages, models: directory, socket, settings = {}, log, ledger, clock, program, turns = {} }: PictureReaderOptions): ProcessPictureReader {
  const models = resolve(directory);
  const { run, ...rest } = createRuns(socket === undefined ? here({ ...pictureProgram(models), ...program }) : elsewhere(socket, 'picture'), { ...DEFAULT_PICTURE_READING, ...settings }, log, { waitMs: WAIT_MS, ...turns });
  return Object.freeze({
    languages,
    async read(scope: TenantScope, bytes: Uint8Array, page?: number) {
      const answer = await run(scope, 'picture', { languages, models, ...(page === undefined ? {} : { page }) }, bytes, MOST_SCAN_BYTES);
      const reason = refusalOf(answer);
      if (OWN_FAULTS.includes(reason)) {
        log('error', 'knowledge.pictures.models', { reason: reason as string });
        await ledger.append(scope, { type: 'knowledge.pictures.refused', actor: { kind: 'service', id: 'picture-reader' }, subject: 'knowledge:pictures', data: { reason: reason as string }, occurredAt: new Date(clock.now()).toISOString() });
      }
      return answer;
    },
    ...rest,
  } satisfies ProcessPictureReader);
}
