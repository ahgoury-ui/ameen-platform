/** How a sealed value looks in a row: JSON for what the store keeps as text, a header and the ciphertext for bytes. */
import { ErrorCodes, PlatformError, type Ciphertext } from '@ameen/kernel';
import type { Ring, SealedKind } from './ring.js';

/**
 * How every sealed text begins, to the letter, and every sealed file. Nothing else is taken for sealed: the
 * rows of a tenant are asked for these beginnings, so one that began differently and still opened would not be counted.
 */
export const TEXT_MARK = '{"$sealed":';
export const BYTES_MARK = Buffer.from('ameen-sealed-1\n', 'latin1');
const notSealed = (): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'sealed store: a value that is not sealed, for a tenant of which everything is');
const damaged = (): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'sealed store: a sealed value is not whole');

export function sealText(ring: Ring, kind: SealedKind, group: string, entry: string, text: string): string {
  return JSON.stringify({ $sealed: ring.seal(kind, group, entry, Buffer.from(text, 'utf8')) });
}

/**
 * One that is an envelope opens or is an error. A row that is no envelope is from before sealing and is returned as it is,
 * but only for a tenant that had rows then: for one that was sealed from its first row it is an error, because the platform did not write it.
 */
export function openText(ring: Ring, kind: SealedKind, group: string, entry: string, text: string): string {
  if (!text.startsWith(TEXT_MARK)) {
    if (ring.strict) throw notSealed();
    return text;
  }
  let sealed: unknown;
  try {
    sealed = (JSON.parse(text) as { readonly $sealed?: unknown }).$sealed;
  } catch {
    throw damaged();
  }
  if (typeof sealed !== 'object' || sealed === null) throw damaged();
  return Buffer.from(ring.open(kind, group, entry, sealed as Ciphertext)).toString('utf8');
}

export function isSealedText(text: string): boolean {
  return text.startsWith(TEXT_MARK);
}

export function sealBytes(ring: Ring, group: string, entry: string, bytes: Uint8Array): Uint8Array {
  const { ciphertext, ...head } = ring.seal('blobs', group, entry, bytes);
  const header = Buffer.from(JSON.stringify(head), 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(header.length);
  return new Uint8Array(Buffer.concat([BYTES_MARK, length, header, Buffer.from(ciphertext, 'base64url')]));
}

export function openBytes(ring: Ring, group: string, entry: string, bytes: Uint8Array): Uint8Array {
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (all.length < BYTES_MARK.length + 2 || !all.subarray(0, BYTES_MARK.length).equals(BYTES_MARK)) {
    if (ring.strict) throw notSealed();
    return bytes;
  }
  const start = BYTES_MARK.length + 2;
  const end = start + all.readUInt16BE(BYTES_MARK.length);
  let head: object;
  try {
    head = JSON.parse(all.subarray(start, end).toString('utf8')) as object;
  } catch {
    throw damaged();
  }
  return ring.open('blobs', group, entry, { ...head, ciphertext: all.subarray(end).toString('base64url') } as Ciphertext);
}
