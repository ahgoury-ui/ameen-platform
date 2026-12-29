/**
 * Files one after the other in the form of `tar`, which every system can open. Only one way of
 * writing is made, and only that one is read: a header that could be understood in two ways, a
 * link, a path that leads out of its directory or anything after the end is refused.
 */
import { ErrorCodes, PlatformError } from '@ameen/kernel';

const BLOCK = 512;
/** The largest file that is made or read. Longer lists are cut into several. */
export const MOST_FILE_BYTES = 32 * 1024 * 1024;
const PATH = /^(?=.{1,100}$)[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/;

export interface TarFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export class TarRefused extends PlatformError {
  constructor(detail: string) {
    super(ErrorCodes.VALIDATION_FAILED, detail);
  }
}

export const isParcelPath = (path: unknown): path is string => typeof path === 'string' && PATH.test(path);

const octal = (value: number, digits: number): string => `${value.toString(8).padStart(digits, '0')}\0`;

function header({ path, size }: { readonly path: string; readonly size: number }): Uint8Array {
  if (!isParcelPath(path)) throw new TarRefused(`a file cannot be called ${JSON.stringify(path)} here`);
  if (size > MOST_FILE_BYTES) throw new TarRefused(`${path} is longer than ${MOST_FILE_BYTES} bytes`);
  const block = new Uint8Array(BLOCK);
  const put = (at: number, text: string): void => block.set(new TextEncoder().encode(text), at);
  put(0, path);
  put(100, octal(0o644, 7));
  put(108, octal(0, 7));
  put(116, octal(0, 7));
  put(124, octal(size, 11));
  // The time a file was made says nothing here: the manifest holds the one that counts.
  put(136, octal(0, 11));
  put(148, '        ');
  put(156, '0');
  put(257, 'ustar\0');
  put(263, '00');
  put(148, `${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `);
  return block;
}

const paddingOf = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;

export function* tarFile({ path, bytes }: TarFile): Generator<Uint8Array> {
  yield header({ path, size: bytes.byteLength });
  yield bytes;
  if (paddingOf(bytes.byteLength) > 0) yield new Uint8Array(paddingOf(bytes.byteLength));
}

export const tarEnd = (): Uint8Array => new Uint8Array(2 * BLOCK);

const same = (a: Uint8Array, b: Uint8Array): boolean => a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);

/** Takes bytes as they come and gives them out in the lengths that are asked for. */
class Bytes {
  readonly #source: AsyncIterator<Uint8Array>;
  #held: Uint8Array[] = [];
  #length = 0;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  /** `undefined` at the end. Rejects when it ends in between. */
  async take(length: number): Promise<Uint8Array | undefined> {
    while (this.#length < length) {
      const { done, value } = await this.#source.next();
      if (done) {
        if (this.#length === 0) return undefined;
        throw new TarRefused('the file was cut short');
      }
      this.#held.push(value);
      this.#length += value.byteLength;
    }
    const out = new Uint8Array(length);
    let at = 0;
    while (at < length) {
      const [first] = this.#held as [Uint8Array];
      const part = first.subarray(0, length - at);
      out.set(part, at);
      at += part.byteLength;
      if (part.byteLength === first.byteLength) this.#held.shift();
      else this.#held[0] = first.subarray(part.byteLength);
    }
    this.#length -= length;
    return out;
  }
}

const textAt = (block: Uint8Array, at: number, length: number): string => {
  const text = new TextDecoder('latin1').decode(block.subarray(at, at + length));
  return text.slice(0, text.includes('\0') ? text.indexOf('\0') : undefined);
};

/** The files in their order, each whole in memory and no more than one at a time. */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<TarFile> {
  const bytes = new Bytes(source);
  for (;;) {
    const block = await bytes.take(BLOCK);
    if (!block) throw new TarRefused('the file has no end, so something may be missing from it');
    if (block.every((byte) => byte === 0)) {
      const last = await bytes.take(BLOCK);
      if (!last?.every((byte) => byte === 0) || (await bytes.take(1)) !== undefined) throw new TarRefused('something follows the end of the file');
      return;
    }
    const [path, size] = [textAt(block, 0, 100), Number.parseInt(textAt(block, 124, 12), 8)];
    if (!isParcelPath(path) || !Number.isSafeInteger(size) || size < 0 || size > MOST_FILE_BYTES || !same(header({ path, size }), block)) throw new TarRefused('this is not a file this platform writes');
    const content = size === 0 ? new Uint8Array(0) : await bytes.take(size);
    const padding = paddingOf(size) === 0 ? new Uint8Array(0) : await bytes.take(paddingOf(size));
    if (!content || !padding?.every((byte) => byte === 0)) throw new TarRefused('the file was cut short');
    yield { path, bytes: content };
  }
}
