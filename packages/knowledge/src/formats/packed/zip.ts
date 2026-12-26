/**
 * Opens the packed files of Office. A list at the end of such a file says what is in it and where.
 * That list is believed only where everything else agrees with it: two readers that find different
 * things in one file are how a file shows one text to a person and another to a program.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { refused } from '../../reading/refused.js';

const MOST_ENTRIES = 10_000;
/** Of all parts that are unpacked, together. */
const MOST_UNPACKED = 96 * 1024 * 1024;
const [LOCAL, CENTRAL, END] = [0x04034b50, 0x02014b50, 0x06054b50];
const [STORED, DEFLATED] = [0, 8];

interface Entry {
  readonly at: number;
  readonly packed: number;
  readonly size: number;
  readonly crc: number;
  readonly method: number;
}

const broken = (): Error => refused('malformed');
/** Names lead to parts within the file and to nothing else. No part is ever written anywhere. */
const isSound = (name: string): boolean => name !== '' && name.length <= 512 && !/[\\\u0000-\u001f:]|^\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(name);

export class Zip {
  readonly #entries = new Map<string, Entry>();
  readonly #view: DataView;
  #left = MOST_UNPACKED;

  constructor(private readonly bytes: Uint8Array) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
      this.#list();
    } catch (error) {
      // Reading behind the end of the file.
      throw error instanceof RangeError ? broken() : error;
    }
  }

  /** The end of the file says where the list is. It has to be the end: nothing may follow but the comment it speaks of. */
  #end(): number {
    for (let at = this.bytes.length - 22; at >= Math.max(0, this.bytes.length - 22 - 65_535); at -= 1) {
      if (this.#view.getUint32(at, true) === END && at + 22 + this.#view.getUint16(at + 20, true) === this.bytes.length) return at;
    }
    throw broken();
  }

  #list(): void {
    const view = this.#view;
    const end = this.#end();
    const [disk, count, size, from] = [view.getUint32(end + 4, true), view.getUint16(end + 10, true), view.getUint32(end + 12, true), view.getUint32(end + 16, true)];
    if (disk !== 0 || count !== view.getUint16(end + 8, true) || count > MOST_ENTRIES || from + size !== end) throw broken();
    const spans: (readonly [from: number, to: number])[] = [];
    let at = from;
    for (let index = 0; index < count; index += 1) {
      if (view.getUint32(at, true) !== CENTRAL) throw broken();
      const [flags, method, crc, packed, unpacked] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true), view.getUint32(at + 16, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true)];
      const [nameLength, extra, comment, begins] = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
      if ((flags & 0x2041) !== 0) throw refused('locked');
      const name = this.#nameAt(at + 46, nameLength);
      const data = this.#dataOf(begins, name, method);
      if (data + packed > from) throw broken();
      spans.push([begins, data + packed]);
      at += 46 + nameLength + extra + comment;
      if (at > end) throw broken();
      if (name.endsWith('/')) continue;
      // Office does not tell names apart by capitals, so two that differ only in them are two answers to one question.
      const key = name.toLowerCase();
      if (!isSound(name) || this.#entries.has(key) || (method !== STORED && method !== DEFLATED) || (method === STORED && packed !== unpacked)) throw broken();
      this.#entries.set(key, { at: data, packed, size: unpacked, crc, method });
    }
    if (at !== end) throw broken();
    // Parts that lie over each other unpack to far more than the file holds.
    spans.sort((a, b) => a[0] - b[0]);
    if (spans.some(([begins], index) => index > 0 && begins < (spans[index - 1] as readonly [number, number])[1])) throw broken();
  }

  #nameAt(at: number, length: number): string {
    if (at + length > this.bytes.length) throw broken();
    return Buffer.from(this.bytes.buffer, this.bytes.byteOffset + at, length).toString('utf8');
  }

  /** Where the content of a part begins. The part itself says its name again, and it has to be the same. */
  #dataOf(at: number, name: string, method: number): number {
    const view = this.#view;
    if (view.getUint32(at, true) !== LOCAL || view.getUint16(at + 8, true) !== method) throw broken();
    const nameLength = view.getUint16(at + 26, true);
    if (this.#nameAt(at + 30, nameLength) !== name) throw broken();
    return at + 30 + nameLength + view.getUint16(at + 28, true);
  }

  has(name: string): boolean {
    return this.#entries.has(name.toLowerCase());
  }

  /** Names of parts, in small letters. */
  names(): readonly string[] {
    return [...this.#entries.keys()];
  }

  /** One part, unpacked. `undefined`: there is none of this name. */
  read(name: string): Uint8Array | undefined {
    const entry = this.#entries.get(name.toLowerCase());
    if (!entry) return undefined;
    this.#left -= entry.size;
    if (this.#left < 0) throw refused('too_large');
    const packed = this.bytes.subarray(entry.at, entry.at + entry.packed);
    let content: Uint8Array;
    try {
      // It ends at the size that was said, whatever is in it.
      content = entry.method === STORED ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
    } catch {
      throw broken();
    }
    if (content.length !== entry.size || crc32(content) !== entry.crc) throw broken();
    return content;
  }

  /** One part as text. */
  text(name: string): string | undefined {
    const bytes = this.read(name);
    if (!bytes) return undefined;
    try {
      const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
      return new TextDecoder(wide, { fatal: true }).decode(bytes);
    } catch {
      throw refused('encoding_broken');
    }
  }
}
