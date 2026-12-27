/** Stands in for the reader and does what no reader should, as the encoding it is told of says, or the language of a picture. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { Worker } from 'node:worker_threads';

const say = (value) => ((text) => process.stdout.write(`${Buffer.byteLength(text)}\n${text}`))(JSON.stringify(value));
const passages = (more = {}) => ({ passages: [{ heading: '', text: 'said by the process', ...more }], hiddenParts: 0, unreadStyles: 0, unseenCharacters: 0, pictures: 0 });
const tried = (run) => {
  try {
    run();
    return 'done';
  } catch (error) {
    return error.code ?? error.name;
  }
};

const DOES = {
  loop() {
    for (;;);
  },
  heap() {
    const all = [];
    for (;;) all.push(new Array(1000).fill({ a: all.length }));
  },
  exit: () => process.exit(3),
  silent: () => setInterval(() => undefined, 1000),
  nonsense: () => process.stdout.write('hello\nworld'),
  'not json': () => process.stdout.write('5\n{"a":'),
  'more than it said': () => process.stdout.write('2\n{}{}{}'),
  'longer than allowed': () => process.stdout.write('99999999999\n'),
  flood() {
    const more = () => {
      while (process.stdout.write('x'.repeat(65_536)));
    };
    process.stdout.write('6000000\n');
    process.stdout.on('drain', more);
    more();
  },
  'a stack trace': () => {
    process.stderr.write('SECRET of the document');
    throw new Error('SECRET of the document');
  },
  'other members': () => say({ ...passages(), more: 1 }),
  'a passage that is too long': () => say(passages({ text: 'x'.repeat(601) })),
  'a passage with a sign nobody sees': () => say(passages({ text: 'a\u200bb' })),
  'a wrong place': () => say(passages({ place: { kind: 'page', number: -1 } })),
  'no passages': () => say({ ...passages(), passages: [] }),
  'an unknown refusal': () => say({ refused: 'SECRET' }),
  'a refusal with words': () => say({ refused: 'locked', detail: 'SECRET' }),
  'own fault and more': () => say({ refused: 'models_missing', detail: 'SECRET' }),
  'a refusal': () => say({ refused: 'locked' }),
  slow: () => setTimeout(() => say(passages()), 400),
  rights: () => {
    const { told } = process.stdin;
    const found = {
      read: tried(() => readFileSync(process.execPath)), list: tried(() => readdirSync('..')), write: tried(() => writeFileSync('left-behind.txt', 'x')), spawn: tried(() => spawnSync(process.execPath, ['-v'])), worker: tried(() => new Worker('1', { eval: true })), native: tried(() => process.dlopen({ exports: {} }, 'x.node')), eval: tried(() => new Function('return 1')()),
      environment: Object.entries(process.env).filter(([, value]) => value !== '').map(([name]) => name), arguments: process.argv.length,
      ...(told.models && { beside: tried(() => readFileSync(`${told.models}/of-the-operator.txt`)), model: tried(() => readFileSync(`${told.models}/lines.onnx`)) }),
    };
    const socket = net.connect(Number(told.limits?.maxSourcePassages ?? 9), '127.0.0.1', () => say(passages({ text: JSON.stringify({ ...found, network: 'open' }) })));
    socket.on('error', (error) => say(passages({ text: JSON.stringify({ ...found, network: error.code }) })));
  },
};

let head = '';
process.stdin.on('data', (part) => {
  if (process.stdin.told) return;
  head += part.toString('latin1');
  if (!head.includes('\n')) return;
  process.stdin.told = JSON.parse(head.slice(0, head.indexOf('\n')));
  DOES[process.stdin.told.charset ?? process.stdin.told.languages[0]]();
});
process.stdin.on('end', () => process.exit(0));
