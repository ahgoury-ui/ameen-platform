/** The start of a process: what its log says, how long it may take, and that it can be stopped meanwhile. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { LogFields } from '../src/log.js';
import { runServer } from '../src/run.js';

const turnOfTheLoop = (): Promise<void> => new Promise((resolve) => void setImmediate(resolve));
const PACKS = join(fileURLToPath(import.meta.url), '../../../../packs');

/** A process whose database accepts connections and never says a word. */
async function stalled(t: TestContext, server: object = {}) {
  const sockets: Socket[] = [];
  const mute = createServer((socket) => void sockets.push(socket.on('error', () => undefined)));
  await new Promise<void>((resolve) => void mute.listen(0, '127.0.0.1', resolve));
  const own = Object.assign(new EventEmitter(), { exit: (code: number) => void exits.push(code) });
  const exits: number[] = [];
  const log: { event: string; fields: LogFields }[] = [];
  const url = `postgres://nobody:none@127.0.0.1:${(mute.address() as AddressInfo).port}/none`;
  const running = runServer({
    config: { environment: 'test', store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' }, packs: { directory: PACKS }, server: { port: 0, ...server } },
    environment: { DATABASE_URL: url }, process: own as unknown as NodeJS.Process, log: (_level, event, fields = {}) => void log.push({ event, fields }),
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    mute.close();
    await running;
  });
  return { own, exits, log };
}
/** Goes round the event loop until something is so. The time only ends a test that hangs, so a busy machine changes nothing. */
const until = async (what: () => boolean, within = 60_000): Promise<void> => {
  for (const end = Date.now() + within; !what() && Date.now() < end; ) await turnOfTheLoop();
};

test('a start that stalls ends the process in time, and the log says how far it came', async (t) => {
  // The test moves the clock of the timers: how long this machine takes to come as far as the store does not count.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { exits, log } = await stalled(t, { startTimeoutMs: 1000 });
  assert.equal(log[0]?.event, 'server.starting', 'the first line comes before any work');
  await until(() => log.some(({ fields }) => fields['stage'] === 'store'));
  t.mock.timers.tick(999);
  assert.deepEqual(exits, [], 'not before its time');
  t.mock.timers.tick(1);
  assert.deepEqual(exits, [1], 'and not a moment later');
  t.mock.timers.reset();
  const stages = log.filter(({ event }) => event === 'server.start.stage').map(({ fields }) => fields['stage']);
  assert.equal(stages.at(-1), 'store');
  assert.deepEqual(log.find(({ event }) => event === 'server.start.timeout')?.fields['stage'], 'store');
});

test('a signal during the start ends it at once', async (t) => {
  const { own, exits, log } = await stalled(t);
  await until(() => log.some(({ fields }) => fields['stage'] === 'store'));
  own.emit('SIGTERM', 'SIGTERM');
  own.emit('SIGTERM', 'SIGTERM');
  assert.deepEqual(exits, [0], 'at once, and once');
  assert.ok(log.some(({ event, fields }) => event === 'server.stopped' && fields['during'] === 'start'));
});
