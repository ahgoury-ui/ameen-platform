/** Sound as WAVE, read as strictly as it is made here: one channel of 16 bits at 16 kHz. Whatever else a client sends is no sound. */
const RATE = 16_000;
const HEAD = 12;
/** Below this nothing but the noise of a room is in it: about 1 % of the most there can be. */
const QUIET = 330;

export interface Wave {
  readonly seconds: number;
  /** Nothing louder than the noise of a room is in it. */
  readonly silent: boolean;
  /** Chunks beside the sound, by name. */
  readonly beside: ReadonlyMap<string, Uint8Array>;
}

function chunksOf(bytes: Uint8Array): Map<string, Uint8Array> | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const name = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.byteLength < HEAD || name(0) !== 'RIFF' || name(8) !== 'WAVE' || view.getUint32(4, true) !== bytes.byteLength - 8) return undefined;
  const found = new Map<string, Uint8Array>();
  for (let at = HEAD; at < bytes.byteLength;) {
    if (at + 8 > bytes.byteLength) return undefined;
    const size = view.getUint32(at + 4, true);
    if (at + 8 + size > bytes.byteLength || found.has(name(at))) return undefined;
    found.set(name(at), bytes.subarray(at + 8, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  return found;
}

/** `undefined` for anything that is not such a sound from its first byte to its last. */
export function readWave(bytes: Uint8Array): Wave | undefined {
  const chunks = chunksOf(bytes);
  const [form, data] = [chunks?.get('fmt '), chunks?.get('data')];
  if (!chunks || !form || form.byteLength < 16 || !data || data.byteLength === 0 || data.byteLength % 2 !== 0) return undefined;
  const says = new DataView(form.buffer, form.byteOffset, form.byteLength);
  if (says.getUint16(0, true) !== 1 || says.getUint16(2, true) !== 1 || says.getUint32(4, true) !== RATE || says.getUint16(14, true) !== 16) return undefined;
  const sound = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let loudest = 0;
  for (let at = 0; at < data.byteLength; at += 2) loudest = Math.max(loudest, Math.abs(sound.getInt16(at, true)));
  return { seconds: data.byteLength / 2 / RATE, silent: loudest < QUIET, beside: new Map([...chunks].filter(([name]) => name !== 'fmt ' && name !== 'data')) };
}

/** Samples as a file, with chunks beside them that a player passes over. */
export function makeWave(samples: Int16Array, beside: Readonly<Record<string, Uint8Array>> = {}): Uint8Array {
  const form = new DataView(new ArrayBuffer(16));
  form.setUint16(0, 1, true);
  form.setUint16(2, 1, true);
  form.setUint32(4, RATE, true);
  form.setUint32(8, RATE * 2, true);
  form.setUint16(12, 2, true);
  form.setUint16(14, 16, true);
  const data = new Uint8Array(samples.length * 2);
  samples.forEach((sample, index) => new DataView(data.buffer).setInt16(index * 2, sample, true));
  const chunks = Object.entries({ 'fmt ': new Uint8Array(form.buffer), ...beside, data });
  const bytes = new Uint8Array(HEAD + chunks.reduce((sum, [, { byteLength }]) => sum + 8 + byteLength + (byteLength % 2), 0));
  const view = new DataView(bytes.buffer);
  const write = (at: number, name: string): void => name.split('').forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  write(8, 'WAVE');
  let at = HEAD;
  for (const [name, content] of chunks) {
    write(at, name);
    view.setUint32(at + 4, content.byteLength, true);
    bytes.set(content, at + 8);
    at += 8 + content.byteLength + (content.byteLength % 2);
  }
  return bytes;
}

/** A quiet tone of this length: something to play where nobody made a voice. */
export function tone(seconds: number): Int16Array {
  return Int16Array.from({ length: Math.max(1, Math.round(seconds * RATE)) }, (_none, index) => Math.round(1200 * Math.sin((2 * Math.PI * 330 * index) / RATE)));
}
