/** Reading a request's body: its size is decided before it is read, and nothing is parsed that was not wanted. */
import type { IncomingMessage } from 'node:http';
import { ErrorCodes } from '@ameen/kernel';
import { HttpError } from './reply.js';

const tooLarge = (): HttpError => new HttpError(ErrorCodes.VALIDATION_FAILED, 413, 'body_too_large');

/** Reads what the client sends, for as long as it is there and `withinMs` at most. */
export function readBytes(request: IncomingMessage, limit: number, withinMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    const failed = (): void => reject(new HttpError(ErrorCodes.VALIDATION_FAILED, 400, 'body_incomplete'));
    // A client that left while it was let in: its events have been, and none will come any more.
    if (request.destroyed) return failed();
    const timer = setTimeout(() => {
      request.pause();
      reject(new HttpError(ErrorCodes.TIMEOUT, 408, 'body_too_slow'));
    }, withinMs);
    request.on('data', (part: Buffer) => {
      size += part.byteLength;
      if (size <= limit) return void parts.push(part);
      // What was read so far is let go, and no more is read: the answer closes the connection.
      parts.length = 0;
      request.pause();
      reject(tooLarge());
    });
    request.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(parts));
    });
    request.on('error', failed);
    // After the end this changes nothing. Without an end the body is lost, also when all of it had arrived.
    request.on('close', () => {
      clearTimeout(timer);
      failed();
    });
  });
}

export async function readJson(request: IncomingMessage, limit: number, withinMs: number): Promise<unknown> {
  const type = request.headers['content-type'] ?? '';
  // Only JSON: a form of another site can send other types without asking the browser first.
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(type)) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 415, 'content_type');
  if (request.headers['content-encoding'] !== undefined) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 415, 'content_encoding');
  if (Number(request.headers['content-length'] ?? 0) > limit) throw tooLarge();
  const bytes = await readBytes(request, limit, withinMs);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new HttpError(ErrorCodes.VALIDATION_FAILED, 400, 'body_not_json');
  }
}
