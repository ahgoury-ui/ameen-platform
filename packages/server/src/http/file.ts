/** Sends a file that is made while it is sent, no faster than it is taken. */
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { Download } from '@ameen/control-plane';
import { SAFE_HEADERS } from './reply.js';

/** How long a file may stand still: checking a long ledger at the end of a pack takes its time, and a reader who has gone away must not hold a place for ever. */
const STILL_MS = 15 * 60_000;

/** Rejects when the file cannot be made. Before its first byte that is an answer like any other; after it the connection breaks off, so that nobody takes a part for the whole. */
export async function sendFile(response: ServerResponse, { name, body }: Download): Promise<void> {
  const pieces = body[Symbol.asyncIterator]();
  let next = await pieces.next();
  const { socket } = response;
  const usual = socket?.timeout ?? 0;
  response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'application/x-tar', 'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"` });
  socket?.setTimeout(STILL_MS);
  const gone = new AbortController();
  response.once('close', () => gone.abort());
  try {
    for (; !next.done && !response.destroyed; next = await pieces.next()) {
      if (next.value.byteLength > 0 && !response.write(next.value) && !response.destroyed) await once(response, 'drain', { signal: gone.signal }).catch(() => undefined);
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
