/** What a reader gives is checked before anything is made of it, and checking it holds nobody up. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { checkRead, type ReadLimits } from '../src/reading/port.js';
import { reasonIs } from './reason.js';

const LIMITS: ReadLimits = { maxDocumentCharacters: 2_000_000, maxSourceCharacters: 300_000, maxSourcePassages: 2000 };
const answer = (count: number, text: string, heading = '') => ({ passages: Array.from({ length: count }, () => ({ heading, text })), hiddenParts: 0, unreadStyles: 0, unseenCharacters: 0, pictures: 0 });
/** The slowest text there is to look at: a letter with as many signs on it as are taken. */
const SIGNS = `a${'\u0301\u0323'.repeat(4)}`.repeat(66);

test('the text of a document is held to its limit whole, before it is looked at', async () => {
  let ways = 0;
  const giveWay = async (): Promise<void> => void (ways += 1);
  await assert.rejects(checkRead(answer(2000, SIGNS), LIMITS, giveWay), reasonIs('reading_failed'));
  assert.equal(ways, 0);
  assert.equal((await checkRead(answer(500, 'x'.repeat(600)), LIMITS)).passages.length, 500);
  await assert.rejects(checkRead(answer(501, 'x'.repeat(600)), LIMITS), reasonIs('reading_failed'));
});

test('the longest document of the slowest text is checked in short pieces', async () => {
  const given = answer(Math.floor(300_000 / SIGNS.length), SIGNS, SIGNS.slice(0, 297));
  const rounds: number[] = [];
  for (let round = 0; round < 3; round += 1) {
    let [since, longest, ways] = [performance.now(), 0, 0];
    const look = (): void => {
      longest = Math.max(longest, performance.now() - since);
      since = performance.now();
    };
    await checkRead(given, LIMITS, async () => (look(), void (ways += 1)));
    look();
    assert.ok(ways >= 9, `${ways}`);
    rounds.push(longest);
  }
  // A few milliseconds by itself; the best of three, because other work on this machine may come in between.
  assert.ok(Math.min(...rounds) < 40, rounds.join());
});

test('a passage with signs nobody sees or too many on one letter is refused; a line break is none', async () => {
  for (const text of ['a\u200bb', 'a\u0000b', 'a\ufe0fb', `a${'\u0301'.repeat(9)}`]) await assert.rejects(checkRead(answer(1, text), LIMITS), reasonIs('reading_failed'), JSON.stringify(text));
  for (const text of ['a\r\nb', 'a\tb', `a${'\u0301'.repeat(8)}`, 'النص العربيّ']) assert.equal((await checkRead(answer(1, text), LIMITS)).passages[0]?.text, text);
});

test('in its process the reader has no door of JavaScript to the network, and makes no WebAssembly', () => {
  const program = `
    const { closeNetwork, withoutWebAssembly } = await import(${JSON.stringify(new URL('../src/reading/alone.ts', import.meta.url).href)});
    closeNetwork(); withoutWebAssembly();
    const [net, http, dgram, dns] = await Promise.all(['net', 'http', 'dgram', 'dns'].map((name) => import('node:' + name)));
    const doors = { fetch: () => fetch('http://127.0.0.1:9'), connect: () => net.connect(9), socket: () => new net.Socket().connect(9), http: () => http.get('http://127.0.0.1:9'), dgram: () => dgram.createSocket('udp4'), dns: () => dns.lookup('x', () => {}) };
    const open = [];
    for (const [name, run] of Object.entries(doors)) try { await run(); open.push(name); } catch (error) { if (error.message !== 'there is no network here') open.push(name + ' ' + error.message); }
    console.log(JSON.stringify([open, typeof WebAssembly]));
    process.exit(0);`;
  const { stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(stdout || 'null'), [[], 'undefined'], stderr);
});
