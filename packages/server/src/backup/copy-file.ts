/**
 * The file of a backup. The first line says in the clear when it was made, with which key and of
 * which schema; every line after it is a portion of rows, compressed and encrypted under a key of
 * this file alone. Each portion is bound to the first line, to its place and to whether it is the
 * last, so a file that was changed, cut short or put together from two does not open. Decision 0101.
 */
import { createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ErrorCodes, PlatformError, cryptoRegistry, type SecretKey } from '@ameen/kernel';
import type { CopyRow, CopyShape, CopyValue } from '@ameen/store';

const FORMAT = 'ameen-backup-v1';
const ALGORITHM = 'aes-256-gcm';
const PORTION_BYTES = 1024 * 1024;
/** Far more than a first line has. A file without line ends is refused before it fills the memory. */
const LONGEST_HEADER = 1024 * 1024;
const LONGEST_LINE = 256 * 1024 * 1024;

export interface CopyHeader extends CopyShape {
  readonly format: typeof FORMAT;
  readonly takenAt: string;
  /** Names the key without telling anything of it. */
  readonly key: string;
  readonly salt: string;
}

export type Counts = Readonly<Record<string, number>>;

const damaged = (detail: string): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the backup is damaged or not complete: ${detail}`);
const digest = (text: string | Uint8Array): string => cryptoRegistry.hash('sha-256', text).value;

/** 32 random bytes in base64 or base64url, as `prepare.sh` and `install.sh` make them. */
export function parseBackupKey(text: string): Uint8Array {
  const bytes = Buffer.from(text.trim(), 'base64url');
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(text.trim()) || bytes.byteLength !== 32) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'the backup key must be 32 random bytes in base64url');
  return bytes;
}

const nameOfKey = (key: Uint8Array): string => digest(Buffer.concat([Buffer.from('ameen.backup.key-name\n'), key])).slice(0, 16);
const keyOfFile = (key: Uint8Array, salt: string): SecretKey<typeof ALGORITHM> =>
  cryptoRegistry.deriveKey({ alg: 'hkdf-sha-256', ikm: key, salt: Buffer.from(salt, 'base64url'), info: FORMAT, derive: { alg: ALGORITHM, kid: 'backup' } });

const boundTo = (header: string, index: number, last: boolean): string => `${header}\n${index}\n${last ? 'last' : 'more'}`;

type Portion = { readonly table: string; readonly rows: readonly CopyRow[] } | { readonly counts: Counts };

const pack = (portion: Portion): Uint8Array =>
  gzipSync(JSON.stringify('counts' in portion ? portion : { table: portion.table, rows: portion.rows.map((row) => row.map((value) => (value instanceof Uint8Array ? { b: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') } : value))) }));

const unpack = (bytes: Uint8Array): Portion =>
  JSON.parse(gunzipSync(bytes).toString('utf8'), (_name, value: unknown) => (typeof value === 'object' && value !== null && 'b' in value && Object.keys(value).length === 1 && typeof value.b === 'string' ? new Uint8Array(Buffer.from(value.b, 'base64')) : value)) as Portion;

const sizeOf = (row: CopyRow): number => row.reduce((sum: number, value: CopyValue) => sum + (typeof value === 'string' || value instanceof Uint8Array ? value.length : 8), 0);

export class CopyWriter {
  readonly #file: FileHandle;
  readonly #key: SecretKey<typeof ALGORITHM>;
  readonly #header: string;
  readonly #counts: Record<string, number> = {};
  #index = 0;
  #waiting: { readonly table: string; readonly rows: CopyRow[]; size: number } | undefined;

  private constructor(file: FileHandle, key: Uint8Array, header: CopyHeader, line: string) {
    this.#file = file;
    this.#key = keyOfFile(key, header.salt);
    this.#header = digest(line);
    for (const { name } of header.tables) this.#counts[name] = 0;
  }

  static async begin(file: FileHandle, key: Uint8Array, shape: CopyShape, takenAt: string): Promise<CopyWriter> {
    const header: CopyHeader = { format: FORMAT, takenAt, key: nameOfKey(key), salt: cryptoRegistry.randomToken(32), database: shape.database, migrations: shape.migrations, tables: shape.tables };
    const line = JSON.stringify(header);
    await file.appendFile(`${line}\n`);
    return new CopyWriter(file, key, header, line);
  }

  async add(table: string, rows: readonly CopyRow[]): Promise<void> {
    for (const row of rows) {
      const size = sizeOf(row);
      if (this.#waiting && (this.#waiting.table !== table || this.#waiting.size + size > PORTION_BYTES)) await this.#flush();
      this.#waiting ??= { table, rows: [], size: 0 };
      this.#waiting.rows.push(row);
      this.#waiting.size += size;
      this.#counts[table] = (this.#counts[table] ?? 0) + 1;
    }
  }

  async end(): Promise<Counts> {
    await this.#flush();
    await this.#seal({ counts: this.#counts }, true);
    return this.#counts;
  }

  async #flush(): Promise<void> {
    if (!this.#waiting) return;
    const { table, rows } = this.#waiting;
    this.#waiting = undefined;
    await this.#seal({ table, rows }, false);
  }

  async #seal(portion: Portion, last: boolean): Promise<void> {
    const { nonce, ciphertext, tag } = cryptoRegistry.encrypt(this.#key, pack(portion), { aad: boundTo(this.#header, this.#index, last) });
    this.#index += 1;
    await this.#file.appendFile(`${nonce}.${tag}.${ciphertext}\n`);
  }
}

/** The lines of a file with whether each is the last. A last line without its line end was cut off. */
async function* linesOf(path: string): AsyncGenerator<{ readonly line: string; readonly last: boolean }> {
  let parts: string[] = [];
  let held = 0;
  let longest = LONGEST_HEADER;
  let before: string | undefined;
  // Base64 and JSON without letters of other scripts in names: one byte is one character.
  for await (const chunk of createReadStream(path, { encoding: 'latin1', highWaterMark: 1024 * 1024 }) as AsyncIterable<string>) {
    const pieces = chunk.split('\n');
    for (const [at, piece] of pieces.entries()) {
      parts.push(piece);
      held += piece.length;
      if (held > longest) throw damaged('a line is too long');
      if (at === pieces.length - 1) break;
      if (before !== undefined) yield { line: before, last: false };
      before = parts.join('');
      [parts, held, longest] = [[], 0, LONGEST_LINE];
    }
  }
  if (held > 0) throw damaged('it ends in the middle of a line');
  if (before !== undefined) yield { line: before, last: true };
}

function parseHeader(line: string): CopyHeader {
  let header: CopyHeader | undefined;
  try {
    header = JSON.parse(line) as CopyHeader;
  } catch {
    // Said below.
  }
  if (typeof header !== 'object' || header === null || typeof header.format !== 'string') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the file is no backup of this platform, or its first line is damaged');
  if (header.format !== FORMAT) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the backup has a format that this release does not know');
  return header;
}

/** What to do with what is in a file, in this order. Nothing is handed over that was not found to be as it was written. */
export interface CopyReading {
  header(header: CopyHeader): Promise<void> | void;
  rows(table: string, rows: readonly CopyRow[]): Promise<void> | void;
}

/** Reads a whole file. Resolves only when every portion was there and every row was counted. */
export async function readCopy(path: string, key: Uint8Array, reading: CopyReading): Promise<{ readonly header: CopyHeader; readonly counts: Counts }> {
  const lines = linesOf(path);
  const first = await lines.next();
  if (first.done) throw damaged('it is empty');
  const header = parseHeader(first.value.line);
  if (header.key !== nameOfKey(key)) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `the backup was made with another key (${String(header.key).slice(0, 16)}, and this one is ${nameOfKey(key)})`);
  const own = keyOfFile(key, header.salt);
  const bound = digest(first.value.line);
  const seen: Record<string, number> = {};
  let counts: Counts | undefined;
  let index = 0;
  for await (const { line, last } of lines) {
    const portion = openPortion(own, line, boundTo(bound, index, last), index);
    // The first line is proved by the first portion that is bound to it.
    if (index === 0) {
      for (const { name } of header.tables) seen[name] = 0;
      await reading.header(header);
    }
    index += 1;
    if ('counts' in portion) counts = portion.counts;
    else {
      seen[portion.table] = (seen[portion.table] ?? 0) + portion.rows.length;
      await reading.rows(portion.table, portion.rows);
    }
  }
  if (!counts) throw damaged('its end is missing');
  if (JSON.stringify(Object.entries(counts).sort()) !== JSON.stringify(Object.entries(seen).sort())) throw damaged('rows are missing');
  return { header, counts };
}

function openPortion(key: SecretKey<typeof ALGORITHM>, line: string, aad: string, index: number): Portion {
  const [nonce = '', tag = '', ciphertext = '', ...more] = line.split('.');
  if (more.length > 0) throw damaged(`portion ${index + 1} has something after its end`);
  let bytes: Uint8Array;
  try {
    bytes = cryptoRegistry.decrypt(key, { alg: ALGORITHM, kid: 'backup', nonce, tag, ciphertext }, { aad });
  } catch {
    throw damaged(`portion ${index + 1} was changed, or what follows it is missing`);
  }
  return unpack(bytes);
}
