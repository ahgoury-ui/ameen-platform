/** The process that reads a document: what it may not do, how it is ended when it goes wrong, and that nobody else waits for it. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { READER_ENTRY, READER_FILES, checkRead, type Format, type ReadLimits } from '@ameen/knowledge';
import { createProcessReader, type ProcessReaderOptions } from '../src/reader/index.js';
import { commandFor } from '../src/reader/process.js';
import { T, reasonIs } from './knowledge-kit.js';

const PROGRAMS = join(import.meta.dirname, 'programs');
const BAD = { entry: join(PROGRAMS, 'reader-gone-bad.mjs'), files: [PROGRAMS] };
const LIMITS: ReadLimits = { maxDocumentCharacters: 2_000_000, maxSourceCharacters: 300_000, maxSourcePassages: 1000 };
const [SHOP, HOTEL, BANK] = [T('demo-shop'), T('demo-hotel'), T('demo-bank')];
/** What some shells of Linux set by themselves; nothing of the server is in it. */
const SHELL_ADDS = process.platform === 'linux' ? ['PWD', 'OLDPWD', 'SHLVL', '_'] : [];
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const request = (does: string, over: { limits?: ReadLimits; format?: Format; bytes?: Uint8Array } = {}) => ({ bytes: encode('SECRET of the document'), format: 'text' as Format, charset: does, limits: LIMITS, ...over });

function readerFor(t: TestContext, options: Partial<ProcessReaderOptions> = {}) {
  const lines: string[] = [];
  const reader = createProcessReader({ log: (...line) => void lines.push(JSON.stringify(line)), program: BAD, ...options });
  t.after(() => reader.close());
  return { reader, lines, gone: async () => {
    for (let tries = 0; reader.running() > 0; tries += 1) {
      assert.ok(tries < 400, 'a process stays');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } };
}

test('a reader that never ends, fills the memory, falls over, floods or talks nonsense is ended, the staff are told why, and nothing of the document gets out', async (t) => {
  const { reader, lines, gone } = readerFor(t, { settings: { timeoutMs: 6000, memoryMb: 192 } });
  const reasonOf = async (does: string): Promise<string> => {
    try {
      await checkRead(await reader.read(SHOP, request(does)), LIMITS);
      return 'read';
    } catch (error) {
      assert.doesNotMatch(`${String(error)} ${JSON.stringify(error)} ${JSON.stringify((error as { details: unknown }).details)}`, /SECRET|\.mjs|programs/);
      return (error as { details: { reason: string } }).details.reason;
    }
  };
  for (const does of ['heap', 'exit', 'longer than allowed', 'flood', 'a stack trace', 'other members', 'a passage that is too long', 'a passage with a sign nobody sees', 'a wrong place', 'no passages', 'an unknown refusal', 'a refusal with words']) assert.equal(await reasonOf(does), 'reading_failed', does);
  for (const does of ['nonsense', 'not json', 'more than it said']) assert.equal(await reasonOf(does), 'reader_unavailable', does);
  assert.equal(await reasonOf('a refusal'), 'locked');
  assert.equal(await reasonOf('slow'), 'read');
  for (const does of ['loop', 'silent']) assert.equal(await reasonOf(does), 'reading_too_long', does);
  await gone();
  assert.ok(lines.length >= 9);
  assert.doesNotMatch(lines.join(), /SECRET|\.mjs|demo-shop/);
  const hows = new Set(lines.map((line) => (JSON.parse(line) as [string, string, { how: string }])[2].how));
  // On Linux the server itself sees that a process holds too much, and may be there before the process falls over.
  if (process.platform === 'linux') hows.delete('memory');
  assert.deepEqual([...hows].sort(), ['crash', 'flood', 'nonsense', 'timeout']);
});

test('a server that cannot start a process says so, and not that the document is damaged', async (t) => {
  const { reader, lines, gone } = readerFor(t, { program: { entry: join(PROGRAMS, 'not-there', 'main.js'), files: [] } });
  await assert.rejects(reader.read(SHOP, request('slow')), (error: Error) => reasonIs('reader_unavailable')(error) && /nothing is wrong with yours/i.test(error.message));
  await gone();
  assert.match(lines.join(), /"no_start"/);
});

test('on Linux the system ends a process that loops when the server that started it is no longer there', { skip: process.platform !== 'linux' && 'Windows ends it together with the server' }, async (t) => {
  const child = spawn(...commandFor(BAD, { timeoutMs: 1000, memoryMb: 192 }), { env: {}, cwd: PROGRAMS, stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  child.stdin?.on('error', () => undefined);
  const ended = new Promise((resolve) => child.on('close', (code, signal) => resolve(signal ?? code)));
  child.stdin?.end(`${JSON.stringify({ ...request('loop'), bytes: undefined })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const limits = readFileSync(`/proc/${child.pid}/limits`, 'latin1');
  assert.match(limits, /cpu time +6 +7 /);
  assert.match(limits, /core file size +0 +0 /);
  assert.equal(await ended, 'SIGXCPU');
});

test('what the process may not do: files, other processes, workers, native code; it is told no surroundings, and its network is open unless Node closes it', async (t) => {
  const { reader } = readerFor(t);
  const server = createServer((socket) => void socket.on('error', () => undefined).end()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const { passages: [passage] } = await checkRead(await reader.read(SHOP, request('rights', { limits: { ...LIMITS, maxSourcePassages: (server.address() as AddressInfo).port } })), LIMITS);
  const { environment, network, ...rest } = JSON.parse(passage?.text ?? '') as Record<string, unknown>;
  assert.deepEqual(rest, { read: 'ERR_ACCESS_DENIED', list: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED', spawn: 'ERR_ACCESS_DENIED', worker: 'ERR_ACCESS_DENIED', native: 'ERR_DLOPEN_DISABLED', eval: 'EvalError', arguments: 2 });
  assert.deepEqual((environment as string[]).filter((name) => !['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', ...SHELL_ADDS].includes(name)), []);
  // Said as it is: Node 24 has no right for the network that could be left out. Where a later one has, it is closed here as well.
  assert.equal(network, process.allowedNodeEnvironmentFlags.has('--allow-net') ? 'ERR_ACCESS_DENIED' : 'open');
  assert.ok(!existsSync(join(PROGRAMS, 'left-behind.txt')));
});

test('the reader itself can open its own code and nothing else, no key, no setting and no data of the server', () => {
  const [entry, ...files] = [READER_ENTRY, ...READER_FILES];
  assert.ok(existsSync(entry), 'run "npm run typecheck" first: the reader is compiled code');
  assert.deepEqual(files.map((file) => file.replace(/[\\/]+/g, '/').replace(/\/$/, '').split('/').slice(-2).join('/')), ['knowledge/dist', 'node_modules/pdfjs-dist']);
  assert.equal(dirname(dirname(entry)), files[0]);
});

test('a small document is read soon, and so is one after the other', async (t) => {
  const { reader } = readerFor(t, { program: { entry: READER_ENTRY, files: READER_FILES }, settings: { atOnce: 1 } });
  const times: number[] = [];
  for (let round = 0; round < 5; round += 1) {
    const began = performance.now();
    const { charset: _none, ...plain } = request('', { bytes: encode('# Fees\n\nA copy costs five.'), format: 'markdown' });
    assert.deepEqual((await checkRead(await reader.read(SHOP, plain), LIMITS)).passages, [{ heading: 'Fees', text: 'A copy costs five.' }]);
    times.push(performance.now() - began);
  }
  // About a fifth of a second by itself. Other work on this machine may come in between.
  assert.ok(Math.min(...times) < 3000, times.join());
});

test('a tenant with many slow documents keeps nobody else waiting, and tenants take turns', async (t) => {
  const { reader } = readerFor(t, { settings: { atOnce: 2, timeoutMs: 4000 }, turns: { waitingPerTenant: 3, waiting: 5 } });
  const order: string[] = [];
  const run = (tenant: typeof SHOP, does: string): Promise<void> => reader.read(tenant, request(does)).then(() => void order.push(tenant.tenantId), (error: { details: { reason: string } }) => void order.push(`${tenant.tenantId} ${error.details.reason}`));
  const slow = [1, 2, 3, 4].map(() => run(SHOP, 'loop'));
  await assert.rejects(reader.read(SHOP, request('slow')), reasonIs('reader_busy'));
  assert.equal(reader.running(), 1, 'one of a tenant at a time');
  assert.deepEqual([SHOP, HOTEL].map((scope) => reader.hasRoom?.(scope)), [false, true]);
  const others = [run(HOTEL, 'slow'), run(HOTEL, 'slow'), run(BANK, 'slow')];
  await assert.rejects(reader.read(BANK, request('slow')), reasonIs('reader_busy'), 'all together are limited too');
  assert.equal(reader.hasRoom?.(BANK), false);
  await Promise.all(others);
  assert.deepEqual(order.filter((one) => !one.startsWith('demo-shop')), ['demo-hotel', 'demo-bank', 'demo-hotel']);
  await reader.close();
  await Promise.all(slow);
  assert.equal(order.filter((one) => one === 'demo-shop stopping').length >= 2, true, order.join());
});

test('whoever waits too long for a turn is told to come again', async (t) => {
  const { reader } = readerFor(t, { settings: { atOnce: 1, timeoutMs: 3000 }, turns: { waitMs: 200 } });
  const first = reader.read(SHOP, request('loop'));
  await assert.rejects(reader.read(HOTEL, request('slow')), reasonIs('reader_busy'));
  await assert.rejects(first, reasonIs('reading_too_long'));
  await checkRead(await reader.read(HOTEL, request('slow')), LIMITS);
});

test('while a reader is stuck, this process goes on', async (t) => {
  const { reader } = readerFor(t, { settings: { timeoutMs: 2000 } });
  const stuck = Promise.allSettled([reader.read(SHOP, request('loop')), reader.read(HOTEL, request('flood'))]);
  let [ticks, over] = [0, false];
  void stuck.then(() => (over = true));
  while (!over) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    ticks += 1;
  }
  assert.ok(ticks > 40, `${ticks}`);
});

test('a stop ends every reader, and nothing is started after it', async () => {
  const reader = createProcessReader({ log: () => undefined, program: BAD, settings: { atOnce: 3 } });
  const reads = Promise.allSettled([SHOP, HOTEL, BANK].map((tenant) => reader.read(tenant, request('loop'))));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(reader.running(), 3);
  const began = performance.now();
  await reader.close();
  assert.ok(performance.now() - began < 4000);
  assert.equal(reader.running(), 0);
  for (const result of await reads) assert.ok(result.status === 'rejected' && reasonIs('stopping')(result.reason));
  await assert.rejects(reader.read(SHOP, request('slow')), reasonIs('stopping'));
  assert.deepEqual(readdirSync(PROGRAMS), ['reader-gone-bad.mjs'], 'no file is left');
});
