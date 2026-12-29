/** Sends a file that is made while it is sent, no faster than it is taken. */
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { Download } from '@ameen/control-plane';
import { SAFE_HEADERS } from './reply.js';

/** How long the server may take for the next piece: checking a long ledger at the end of a pack takes its time. */
const STILL_MS = 15 * 60_000;
/** How long a reader may take nothing. A tenant has one file made at a time, and nobody may hold that place without reading. */
const READER_MS = 60_000;
/** Small enough that a slow line takes one well within that time. */
const PART = 64 * 1024;

/** Resolves when the reader took what was written, or has gone; lets go of one who takes nothing. */
async function taken(response: ServerResponse, gone: AbortSignal, readerMs: number): Promise<void> {
  const still = setTimeout(() => response.destroy(), readerMs);
  await once(response, 'drain', { signal: gone }).catch(() => undefined);
  clearTimeout(still);
}

/** Rejects when the file cannot be made. Before its first byte that is an answer like any other; after it the connection breaks off, so that nobody takes a part for the whole. */
export async function sendFile(response: ServerResponse, { name, body }: Download, { readerMs = READER_MS }: { readonly readerMs?: number } = {}): Promise<void> {
  const pieces = body[Symbol.asyncIterator]();
  let next = await pieces.next();
  const { socket } = response;
  const usual = socket?.timeout ?? 0;
  const gone = new AbortController();
  response.once('close', () => gone.abort());
  try {
    response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'application/x-tar', 'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"` });
    // The head goes now. With the first piece it would wait for the server to come round to its sockets, and a file that fails before that would end a connection that had said nothing.
    response.flushHeaders();
    socket?.setTimeout(STILL_MS);
    for (; !next.done && !response.destroyed; next = await pieces.next()) {
      for (let at = 0; at < next.value.byteLength && !response.destroyed; at += PART) {
        if (!response.write(next.value.subarray(at, at + PART)) && !response.destroyed) await taken(response, gone.signal, readerMs);
      }
    }
    if (next.done) response.end();
  } catch (error) {
    response.destroy();
    throw error;
  } finally {
    // Whoever made it is told that nobody reads on.
    if (!next.done) await pieces.return?.();
    socket?.setTimeout(usual);
  }
}
