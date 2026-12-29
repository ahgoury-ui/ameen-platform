/** A file that is made while it is sent: at the pace of its reader, and not for one who has stopped taking it. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { Download } from '@ameen/control-plane';
import { sendFile } from '../src/http/file.js';

const MEGABYTE = 1024 * 1024;

async function sending(t: TestContext, pieces: number, stillMs: number) {
  const seen = { made: 0, closed: 0, failed: 0 };
  async function* body(): AsyncGenerator<Uint8Array> {
    try {
      for (; seen.made < pieces; seen.made += 1) yield new Uint8Array(MEGABYTE);
    } finally {
      seen.closed += 1;
    }
  }
  const server = createServer((_, response) => void sendFile(response, new Download('a.tar', body()), { readerMs: stillMs }).catch(() => void (seen.failed += 1)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const outgoing = request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', agent: false });
  outgoing.on('error', () => undefined);
  outgoing.end();
  const [response] = (await once(outgoing, 'response')) as [IncomingMessage];
  response.on('error', () => undefined);
  return { seen, response, outgoing };
}
async function until(true_: () => boolean): Promise<void> {
  for (let tries = 0; !true_() && tries < 400; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
}

test('a reader who goes away ends the making of the file at once', { timeout: 30_000 }, async (t) => {
  const { seen, response, outgoing } = await sending(t, 1000, 60_000);
  await once(response, 'data');
  outgoing.destroy();
  await until(() => seen.closed > 0);
  assert.equal(seen.closed, 1);
  assert.ok(seen.made < 200, `${seen.made} pieces were made for nobody`);
});

test('a reader who takes nothing any more is let go, and one who is slow is not', { timeout: 30_000 }, async (t) => {
  const stalled = await sending(t, 1000, 300);
  stalled.response.pause();
  await until(() => stalled.seen.closed > 0);
  assert.deepEqual([stalled.seen.closed, stalled.seen.made < 200], [1, true]);
  stalled.outgoing.destroy();

  const slow = await sending(t, 30, 300);
  let bytes = 0;
  // Three times as long as the limit altogether, and never as long as the limit without taking anything.
  slow.response.on('data', (part: Buffer) => {
    bytes += part.length;
    slow.response.pause();
    setTimeout(() => slow.response.resume(), 2);
  });
  const began = Date.now();
  await once(slow.response, 'end');
  assert.equal(bytes, 30 * MEGABYTE);
  assert.ok(Date.now() - began > 600, String(Date.now() - began));
});

test('a file that fails right after its first piece, before the server has come round to its sockets, is an answer that began and broke off', { timeout: 30_000 }, async (t) => {
  // Nothing between the first piece and the failure waits for anything outside: what was written is still held back when the connection is ended.
  async function* body(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array(1024);
    throw new Error('the closing entry cannot be written');
  }
  let failed = 0;
  const server = createServer((_, response) => void sendFile(response, new Download('a.tar', body())).catch(() => void (failed += 1)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const outgoing = request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', agent: false });
  const answered = new Promise<number | string>((resolve) => {
    outgoing.on('error', (error) => resolve(error.message));
    outgoing.on('response', (response: IncomingMessage) => {
      response.on('error', () => undefined);
      response.on('close', () => resolve(response.complete ? 'whole' : (response.statusCode ?? 0)));
      response.resume();
    });
  });
  outgoing.end();
  assert.equal(await answered, 200, 'the reader sees that a file began and did not end, not a connection that said nothing');
  assert.equal(failed, 1);
});
