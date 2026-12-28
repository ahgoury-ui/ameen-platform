/** The reader in a place of its own: it reads only where the network is closed, a server gives a document to nobody else, and nothing is read on the server's side instead. */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { checkRead, type Format, type ReadLimits } from '@ameen/knowledge';
import { createProcessReader } from '../src/reader/index.js';
import { SURROUNDINGS, missingWalls, openNetwork, type Surroundings } from '../src/reader/network.js';
import { createPictureReader } from '../src/reader/pictures.js';
import { startReader, type ReaderServiceOptions } from '../src/reader/service.js';
import { startServer } from '../src/server.js';
import { parseOperatorSettings } from '../src/settings.js';
import { T, reasonIs } from './knowledge-kit.js';

const PROGRAMS = join(import.meta.dirname, 'programs');
const BAD = { entry: join(PROGRAMS, 'reader-gone-bad.mjs'), files: [PROGRAMS] };
const LIMITS: ReadLimits = { maxDocumentCharacters: 2_000_000, maxSourceCharacters: 300_000, maxSourcePassages: 1000 };
const [SHOP, HOTEL] = [T('demo-shop'), T('demo-hotel')];
const request = (does: string) => ({ bytes: new TextEncoder().encode('SECRET of the document'), format: 'text' as Format, charset: does, limits: LIMITS });
const markdown = { bytes: new TextEncoder().encode('# Fees\n\nA copy costs five.'), format: 'markdown' as Format, limits: LIMITS };
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const loopback = { lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }] } as ReturnType<Surroundings['interfaces']>;
/** A place with every wall. This machine has none of them. */
const CLOSED: Surroundings = { interfaces: () => loopback, wayTo: async () => 'ENETUNREACH', memory: () => 2 ** 31 };

let count = 0;
function socketFor(t: TestContext): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\ameen-reader-${process.pid}-${(count += 1)}`;
  const directory = mkdtempSync(join(tmpdir(), 'ameen-reader-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'reader.sock');
}

async function pair(t: TestContext, over: Partial<ReaderServiceOptions> = {}, settings = {}) {
  const socket = socketFor(t);
  const lines: string[] = [];
  const service = await startReader({ socketPath: socket, log: (...line) => void lines.push(JSON.stringify(line)), around: CLOSED, programs: { document: BAD, picture: BAD }, ...over });
  const reader = createProcessReader({ log: (...line) => void lines.push(JSON.stringify(line)), socket, settings });
  t.after(async () => {
    await reader.close();
    await service.stop();
  });
  return { socket, service, reader, lines };
}

test('the network counts as closed only where the system itself says that there is no way out', async () => {
  assert.equal(await openNetwork(CLOSED), undefined);
  const card = { ...loopback, eth0: loopback?.['lo']?.map((address) => ({ ...address, internal: false })) };
  assert.match(String(await openNetwork({ ...CLOSED, interfaces: () => card })), /network card/);
  assert.match(String(await openNetwork({ ...CLOSED, wayTo: async (family) => (family === 'udp6' ? undefined : 'ENETUNREACH') })), /has a way/);
  for (const tcp of [undefined, 'ETIMEDOUT', 'ECONNREFUSED']) assert.match(String(await openNetwork({ ...CLOSED, wayTo: async (family) => (family === 'tcp4' ? tcp : 'EPERM') })), /to other machines/, 'datagrams and network cards are refused, and a connection is not');
  assert.match(String(await openNetwork({ ...CLOSED, wayTo: async () => 'EMFILE' })), /does not say/, 'another fault proves nothing');
  // As Node 24 says it on Linux, where the number is not negative and the name is not known.
  const failing = (errno: number) => () => { throw Object.assign(new Error('no'), { code: 'ERR_SYSTEM_ERROR', info: { errno, code: `Unknown system error ${errno}`, syscall: 'uv_interface_addresses' } }); };
  const blind = { ...CLOSED, interfaces: failing(constants.errno.EAFNOSUPPORT), wayTo: async () => 'EAFNOSUPPORT' };
  assert.equal(await openNetwork(blind), undefined, 'a process without a right to sockets cannot look, and has no way either');
  // Only the cards are hidden from it: what a network plugin refuses is no wall, and the server of the same pod is on the loopback.
  for (const family of ['udp4', 'udp6', 'tcp4', 'tcp6']) for (const code of ['ECONNREFUSED', 'ENETUNREACH', undefined]) {
    const wayTo: Surroundings['wayTo'] = async (asked, address) => (asked === family && ['127.0.0.1', '::1'].includes(address) ? code : 'EACCES');
    assert.match(String(await openNetwork({ ...blind, wayTo })), /cannot be looked at/, `${family} ${code}`);
  }
  assert.match(String(await openNetwork({ ...CLOSED, interfaces: failing(constants.errno.EMFILE) })), /network card/);
  assert.deepEqual((await missingWalls({ ...CLOSED, memory: () => 0, wayTo: async () => undefined })).length, 2);
});

test('the trial asks the system itself: there is a way on loopback, and what is said of others has a name', async () => {
  assert.equal(await SURROUNDINGS.wayTo('udp4', '127.0.0.1'), undefined);
  // Somebody says no at once, or, on Windows, only after a while: either way there is a way.
  assert.ok(['ECONNREFUSED', undefined].includes(await SURROUNDINGS.wayTo('tcp4', '127.0.0.1')));
  for (const family of ['udp4', 'tcp4'] as const) {
    const code = await SURROUNDINGS.wayTo(family, '192.0.2.1');
    assert.ok(code === undefined || /^E[A-Z]+$/.test(code), String(code));
  }
});

test('without a closed network, or without a limit on memory, it does not start, and says what is missing', async (t) => {
  const start = (around: Partial<Surroundings>) => startReader({ socketPath: socketFor(t), log: () => undefined, around: { ...CLOSED, ...around } });
  await assert.rejects(start({ wayTo: async () => undefined }), /does not start: the network is open/);
  await assert.rejects(start({ memory: () => 0 }), /does not start: the system sets no limit on memory/);
});

test('a document is read by the real program on the other side, and the answer is the same as here', async (t) => {
  const { reader, socket } = await pair(t, { programs: {} });
  assert.deepEqual((await checkRead(await reader.read(SHOP, markdown), LIMITS)).passages, [{ heading: 'Fees', text: 'A copy costs five.' }]);
  if (process.platform !== 'win32') assert.equal(statSync(socket).mode & 0o777, 0o660, 'nobody else may open the socket');
});

test('what goes wrong on the other side has the same names as here, and nothing of the document gets out', async (t) => {
  const { reader, lines } = await pair(t, {}, { timeoutMs: 4000, memoryMb: 192 });
  const reasonOf = async (does: string) => reader.read(SHOP, request(does)).then(async (answer) => checkRead(answer, LIMITS)).then(() => 'read', (error: { details: { reason: string } }) => error.details.reason);
  for (const does of ['heap', 'exit', 'flood', 'a stack trace', 'other members']) assert.equal(await reasonOf(does), 'reading_failed', does);
  assert.equal(await reasonOf('nonsense'), 'reader_unavailable');
  assert.equal(await reasonOf('a refusal'), 'locked');
  assert.equal(await reasonOf('slow'), 'read');
  assert.equal(await reasonOf('loop'), 'reading_too_long');
  assert.doesNotMatch(lines.join(), /SECRET|\.mjs|demo-shop/);
});

test('a network that comes later is noticed at the next document: none is given to it, and none is read here instead', async (t) => {
  let way: string | undefined = 'ENETUNREACH';
  const { reader, lines } = await pair(t, { around: { ...CLOSED, wayTo: async () => way } });
  await checkRead(await reader.read(SHOP, request('slow')), LIMITS);
  way = undefined;
  await assert.rejects(reader.read(SHOP, request('slow')), reasonIs('reader_unavailable'));
  assert.match(lines.join(), /reader\.network\.open/);
});

test('a server gives its document to nobody that does not say that its network is closed, and reads nothing by itself when nobody is there', async (t) => {
  for (const says of ['{"reader":1,"closed":false}\n', '{"reader":2,"closed":true}\n', '{"closed":true}\n', 'hello\n', '[]\n', '{"reader":1,"closed":true}\n5\n']) {
    const socket = socketFor(t);
    let got = '';
    const open: Socket[] = [];
    const server = createServer((one) => {
      open.push(one.on('error', () => undefined));
      one.on('data', (part) => (got += part.toString()));
      one.write(says);
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    const reader = createProcessReader({ log: () => undefined, socket, program: BAD });
    await assert.rejects(reader.read(SHOP, request('slow')), reasonIs('reader_unavailable'), says);
    assert.equal(got, '', says);
    for (const one of open) one.destroy();
    server.close();
  }
  const alone = createProcessReader({ log: () => undefined, socket: socketFor(t), program: BAD });
  await assert.rejects(alone.read(SHOP, request('slow')), reasonIs('reader_unavailable'));
});

test('one reads after the other where there is one place; who leaves is not waited for; and a stop ends what is read', async (t) => {
  const { reader, service, socket } = await pair(t, { atOnce: 1 }, { atOnce: 2, timeoutMs: 20_000 });
  const first = reader.read(SHOP, request('silent'));
  void first.catch(() => undefined);
  await pause(500);
  // Two that wait and leave again take no place with them.
  for (let n = 0; n < 2; n += 1) {
    const gone = connect(socket).on('error', () => undefined);
    await pause(50);
    gone.destroy();
  }
  const other = createProcessReader({ log: () => undefined, socket });
  let read = false;
  const second = other.read(HOTEL, request('slow')).then((answer) => ((read = true), checkRead(answer, LIMITS)));
  await pause(1000);
  assert.equal(read, false);
  await reader.close();
  await assert.rejects(first, reasonIs('stopping'));
  await second;
  const last = other.read(HOTEL, request('silent'));
  void last.catch(() => undefined);
  await pause(500);
  const began = performance.now();
  await service.stop();
  await assert.rejects(last, (error: Error) => reasonIs('reading_failed')(error) || reasonIs('reader_unavailable')(error));
  assert.ok(performance.now() - began < 4000);
});

test('whoever says nothing of ours is given no process', async (t) => {
  const { socket } = await pair(t);
  for (const says of ['x\n', '{"kind":"shell","size":0,"limits":{},"told":{}}\n', `{"kind":"document","size":0,"limits":{"timeoutMs":1000,"memoryMb":99999,"maxAnswerBytes":10},"told":{}}\n`, 'y'.repeat(70_000)]) {
    const heard = await new Promise<string>((resolve) => {
      let all = '';
      const one = connect(socket, () => one.write(says)).on('error', () => undefined).on('data', (part) => (all += part.toString())).on('close', () => resolve(all));
    });
    assert.equal(heard, '{"reader":1,"closed":true}\n', says.slice(0, 40));
  }
});

test('pictures go the same way, and where the files are is said by the reader and not by the server', async (t) => {
  const socket = socketFor(t);
  const service = await startReader({ socketPath: socket, log: () => undefined, around: CLOSED });
  const entries: string[] = [];
  const reader = createPictureReader({ languages: ['en'], models: '/not/asked', socket, log: () => undefined, clock: { now: () => 0 }, ledger: { append: async (_scope, { type }) => (entries.push(type), {} as never) } });
  t.after(async () => {
    await reader.close();
    await service.stop();
  });
  assert.deepEqual(await reader.read(SHOP, new Uint8Array([1])), { refused: 'models_missing' });
  assert.deepEqual(entries, ['knowledge.pictures.refused']);
});

test('web addresses are read by default only where documents are read without a network, and no is no', () => {
  const read = (knowledge: object, closed: boolean) => parseOperatorSettings(JSON.stringify({ knowledge }), [], closed).knowledge.addresses;
  assert.deepEqual([read({}, false), read({}, true), read({ addresses: false }, true), read({ addresses: true }, false)], [false, true, false, true]);
});

test('a server that is told of a closed reader reads nowhere else, documents and pictures alike', async (t) => {
  const socket = socketFor(t);
  // One pack, which needs no code of its own.
  const packs = mkdtempSync(join(tmpdir(), 'ameen-packs-'));
  cpSync(join(import.meta.dirname, '../../../packs/generic'), join(packs, 'generic'), { recursive: true });
  t.after(() => rmSync(packs, { recursive: true, force: true }));
  const start = (over: object) => startServer({ config: { packs: { directory: packs }, server: { port: 0, ...over } }, settings: { knowledge: { pictures: { languages: ['en'], models: PROGRAMS } } }, log: () => undefined });
  const told = await start({ readerSocket: socket });
  t.after(() => told.stop());
  const { reader, pictureReader, settings } = told.modules;
  assert.equal(settings.knowledge.addresses, true);
  await assert.rejects(reader.read(SHOP, markdown), reasonIs('reader_unavailable'), 'nobody is there, so nothing is read');
  await assert.rejects(async () => pictureReader?.read(SHOP, new Uint8Array([1])), reasonIs('reader_unavailable'));
  const service = await startReader({ socketPath: socket, log: () => undefined, around: CLOSED });
  t.after(() => service.stop());
  assert.equal((await checkRead(await reader.read(SHOP, markdown), LIMITS)).passages.length, 1, 'and as soon as it is there, it reads');
  const other = await start({});
  t.after(() => other.stop());
  assert.equal(other.modules.settings.knowledge.addresses, false);
});
