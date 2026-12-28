/** Takes a copy of everything the database holds, while the server goes on serving from it. */
import { open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { openCopySource, type CopyPlace } from '@ameen/store';
import { CopyWriter, readCopy, type Counts } from './copy-file.js';

export interface BackupOptions {
  readonly from: CopyPlace;
  readonly key: Uint8Array;
  readonly directory: string;
  /** How many of the newest copies stay. Without it none is ever removed. */
  readonly keep?: number;
  readonly now?: () => Date;
}

export interface BackupTaken {
  readonly file: string;
  readonly takenAt: string;
  readonly bytes: number;
  readonly counts: Counts;
  readonly removed: readonly string[];
  /** Parts of backups that were killed, which were taken away. */
  readonly abandoned: readonly string[];
}

const NAME = /^ameen-\d{8}T\d{9}Z\.backup$/;
const UNFINISHED = '.unfinished';
/** A backup that runs says so on its file all the time. One that has said nothing for an hour was killed. */
const SAYS_EVERY_MS = 60_000;
const ABANDONED_MS = 60 * 60_000;

export async function takeBackup({ from, key, directory, keep, now = () => new Date() }: BackupOptions): Promise<BackupTaken> {
  if (keep !== undefined && (!Number.isSafeInteger(keep) || keep < 1)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'at least one copy must stay');
  // Before the database is asked for its moment: everything up to this time is in the copy.
  const takenAt = now().toISOString();
  const source = await openCopySource(from);
  const file = join(directory, `ameen-${takenAt.replace(/[-:.]/g, '')}.backup`);
  const working = file + UNFINISHED;
  let made = false;
  let stop = (): void => undefined;
  try {
    const handle = await open(working, 'wx', 0o600);
    made = true;
    stop = keepFresh(working);
    let abandoned: readonly string[] = [];
    let counts: Counts;
    try {
      abandoned = await removeAbandoned(directory, (await handle.stat()).mtimeMs);
      const writer = await CopyWriter.begin(handle, key, source.shape, takenAt);
      for (const table of source.shape.tables) for await (const rows of source.rows(table)) await writer.add(table.name, rows);
      counts = await writer.end();
      await handle.sync();
    } finally {
      await handle.close();
    }
    // It gets its name only when what is on the disk was read again and is all there.
    await readCopy(working, key, { header: () => undefined, rows: () => undefined });
    stop();
    await rename(working, file);
    await keepName(directory);
    const { size } = await stat(file);
    return { file, takenAt, bytes: size, counts, removed: keep === undefined ? [] : await removeOld(directory, keep), abandoned };
  } catch (error) {
    if (made) await rm(working, { force: true });
    throw error;
  } finally {
    stop();
    await source.close();
  }
}

/** The name must survive a power cut too. Windows opens no directories, and keeps names by itself. */
async function keepName(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Lets others see that the file is being written, also while the database is waited for. Returns what ends it. */
export function keepFresh(path: string, everyMs = SAYS_EVERY_MS): () => void {
  const timer = setInterval(() => void utimes(path, new Date(), new Date()).catch(() => undefined), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** What backups left that were killed. `now` is the time of a file that was just made there: the disk's own clock, which another machine may share. */
async function removeAbandoned(directory: string, now: number): Promise<readonly string[]> {
  const gone: string[] = [];
  for (const name of await readdir(directory)) {
    if (!name.endsWith(UNFINISHED) || !NAME.test(name.slice(0, -UNFINISHED.length))) continue;
    try {
      if (now - (await stat(join(directory, name))).mtimeMs < ABANDONED_MS) continue;
      await rm(join(directory, name));
      gone.push(name);
    } catch {
      // Gone meanwhile, or somebody else's: no reason to go without a backup.
    }
  }
  return gone;
}

/** Only files with the name of a finished backup are looked at, and the names are in the order of time. */
async function removeOld(directory: string, keep: number): Promise<readonly string[]> {
  const old = (await readdir(directory)).filter((name) => NAME.test(name)).sort().slice(0, -keep);
  for (const name of old) await rm(join(directory, name));
  return old;
}
