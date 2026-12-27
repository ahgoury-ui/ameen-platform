/**
 * What the reading process does to itself before it opens a document. It began without a right to
 * files, processes, workers and native code (decision 0081). Two things Node does not take away
 * from it by itself are dealt with here: memory outside the heap, and the network.
 *
 * The network is only closed at its doors in JavaScript. That stops a library that would fetch what
 * a document names. It would not stop code that somebody else brought to run here: for that the
 * network itself must be closed to the process.
 */
import dns from 'node:dns';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

export const EXIT_MEMORY = 71;
export const EXIT_LEFT_ALONE = 72;

function closed(): never {
  throw new Error('there is no network here');
}

export function closeNetwork(): void {
  // Everything that connects goes through one of these, `fetch` and `http` included.
  net.Socket.prototype.connect = closed as never;
  net.connect = net.createConnection = closed as never;
  net.Server.prototype.listen = closed as never;
  dgram.createSocket = closed as never;
  Object.assign(dns, { lookup: closed, resolve: closed, Resolver: closed });
  syncBuiltinESMExports();
  for (const name of ['fetch', 'WebSocket', 'EventSource']) Object.defineProperty(globalThis, name, { value: closed });
}

/**
 * Node lets code of this kind be made even where making code out of text is off. Only what unpacks
 * pictures would use it, and its memory is counted by nobody here.
 */
export function withoutWebAssembly(): void {
  Reflect.deleteProperty(globalThis, 'WebAssembly');
}

/** For the one process that needs code of this kind: it may not hold more than `most` bytes, however the code was made. */
export function limitWebAssembly(most: number): void {
  const code = (globalThis as unknown as { readonly WebAssembly: { Memory: new (wanted: { initial: number; maximum?: number }) => object } }).WebAssembly;
  const Own = code.Memory;
  const pages = Math.floor(most / 65_536);
  code.Memory = new Proxy(Own, { construct: (target, [wanted]: [{ initial: number; maximum?: number }]) => new target({ ...wanted, maximum: Math.min(wanted.maximum ?? pages, pages) }) });
}

/** Libraries write warnings, and a warning can quote the document. */
export function silence(): void {
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'] as const) console[name] = () => undefined;
  process.removeAllListeners('warning');
}

/** So much is asked for before it is looked at again how much there is. */
const BETWEEN_LOOKS = 4 * 1024 * 1024;

/**
 * Ends the process when it holds more than `most` bytes. The limit of the heap does not count what
 * lies in arrays of bytes, which is where pictures, fonts and unpacked files go, and no timer runs
 * while a document is worked on: so whoever asks for such an array is stopped there.
 */
export function limitMemory(most: number): void {
  let since = 0;
  const asked = (size: unknown): void => {
    if (typeof size !== 'number') return;
    since += size;
    if (since < BETWEEN_LOOKS) return;
    if (size > most || process.memoryUsage.rss() + size > most) process.exit(EXIT_MEMORY);
    since = 0;
  };
  for (const name of ['ArrayBuffer', 'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'] as const) {
    const Own = globalThis[name] as unknown as { new(...given: unknown[]): object; readonly BYTES_PER_ELEMENT?: number };
    const counted: unknown = new Proxy(Own, {
      construct(target, given: unknown[], called) {
        const first = given[0];
        if (typeof first === 'number') asked(first * (Own.BYTES_PER_ELEMENT ?? 1));
        else if (typeof first === 'object' && first !== null && 'length' in first) asked((first.length as number) * (Own.BYTES_PER_ELEMENT ?? 1));
        return Reflect.construct(target, given, called === counted ? target : called) as object;
      },
    });
    Object.defineProperty(globalThis, name, { value: counted, writable: true, configurable: true });
    // What is copied or made from an array asks its own constructor.
    if (name !== 'ArrayBuffer') Object.defineProperty(Own.prototype, 'constructor', { value: counted, writable: true, configurable: true });
  }
}
