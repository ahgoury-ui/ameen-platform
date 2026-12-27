/** Takes a copy of everything the database holds, while the server goes on serving from it. */
import { open, readdir, rename, rm, stat } from 'node:fs/promises';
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
}

const NAME = /^ameen-\d{8}T\d{9}Z\.backup$/;
const UNFINISHED = '.unfinished';

export async function takeBackup({ from, key, directory, keep, now = () => new Date() }: BackupOptions): Promise<BackupTaken> {
  if (keep !== undefined && (!Number.isSafeInteger(keep) || keep < 1)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'at least one copy must stay');
  // Before the database is asked for its moment: everything up to this time is in the copy.
  const takenAt = now().toISOString();
  const source = await openCopySource(from);
  const file = join(directory, `ameen-${takenAt.replace(/[-:.]/g, '')}.backup`);
  const working = file + UNFINISHED;
  let made = false;
  try {
    const handle = await open(working, 'wx', 0o600);
    made = true;
    let counts: Counts;
    try {
      const writer = await CopyWriter.begin(handle, key, source.shape, takenAt);
      for (const table of source.shape.tables) for await (const rows of source.rows(table)) await writer.add(table.name, rows);
      counts = await writer.end();
      await handle.sync();
    } finally {
      await handle.close();
    }
    // It gets its name only when what is on the disk was read again and is all there.
    await readCopy(working, key, { header: () => undefined, rows: () => undefined });
    await rename(working, file);
    await keepName(directory);
    const { size } = await stat(file);
    return { file, takenAt, bytes: size, counts, removed: keep === undefined ? [] : await removeOld(directory, keep) };
  } catch (error) {
    if (made) await rm(working, { force: true });
    throw error;
  } finally {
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

/** Only files with the name of a finished backup are looked at, and the names are in the order of time. */
async function removeOld(directory: string, keep: number): Promise<readonly string[]> {
  const old = (await readdir(directory)).filter((name) => NAME.test(name)).sort().slice(0, -keep);
  for (const name of old) await rm(join(directory, name));
  return old;
}
