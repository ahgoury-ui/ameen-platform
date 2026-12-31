/** The parts of the voice that need no server: the sound as bytes, what a provider says of its certainty, and the operator's setting. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { parseOperatorSettings } from '../src/settings.js';
import { madeUpSound, saidIn } from '../src/voice/offline.js';
import { certaintyOf } from '../src/voice/over-http.js';
import { speakersOf } from '../src/voice/speakers.js';
import { makeWave, readWave, tone } from '../src/voice/wav.js';

test('a sound is read as one channel of 16 bits at 16 kHz, whole, and nothing else is one', () => {
  const bytes = makeWave(tone(2), { note: new Uint8Array([1, 2, 3]) });
  const wave = readWave(bytes);
  assert.deepEqual([wave?.seconds, wave?.silent, [...(wave?.beside.get('note') ?? [])]], [2, false, [1, 2, 3]]);
  assert.equal(readWave(makeWave(new Int16Array(1600)))?.silent, true);
  const changed = (at: number, value: number): Uint8Array => bytes.map((byte, index) => (index === at ? value : byte));
  for (const [what, at, value] of [['two channels', 22, 2], ['8 bits', 34, 8], ['another rate', 25, 0x40], ['another coding', 20, 3], ['another size', 4, 0], ['another chunk length', 16, 200]] as const) assert.equal(readWave(changed(at, value)), undefined, what);
  for (const cut of [0, 3, 11, 12, 19, 40, bytes.byteLength - 1]) assert.equal(readWave(bytes.subarray(0, cut)), undefined, String(cut));
  // It stands somewhere in a larger buffer, as what is read from a request does.
  const inside = new Uint8Array(bytes.byteLength + 7);
  inside.set(bytes, 7);
  assert.equal(readWave(inside.subarray(7))?.seconds, 2);
});

test('the offline provider hears what is written beside the sound, and nothing in the sound of a microphone', async () => {
  assert.deepEqual(saidIn(madeUpSound({ text: 'نعم', certainty: 0.9 })), { text: 'نعم', certainty: 0.9 });
  assert.equal(saidIn(makeWave(tone(1))), undefined);
  assert.equal(saidIn(new TextEncoder().encode('RIFF')), undefined);
});

test('certainty is what the provider says in the form it was set to, between 0 and 1, and otherwise unknown', () => {
  const near = (value: number | undefined, wanted: number): void => assert.ok(Math.abs((value ?? -1) - wanted) < 1e-9, String(value));
  near(certaintyOf({ logprobs: [{ logprob: -0.1 }, { logprob: -0.3 }] }, 'logprobs'), Math.exp(-0.2));
  near(certaintyOf({ segments: [{ avg_logprob: -0.1, no_speech_prob: 0.2 }, { avg_logprob: -0.5, no_speech_prob: 0.5 }] }, 'segments'), Math.exp(-0.5) * 0.5);
  near(certaintyOf({ logprobs: [{ logprob: 3 }] }, 'logprobs'), 1);
  for (const body of [{}, { logprobs: [] }, { logprobs: [{}] }, { logprobs: 'sure' }, { logprobs: [null] }]) assert.equal(certaintyOf(body, 'logprobs'), undefined, JSON.stringify(body));
  assert.equal(certaintyOf({ segments: [{ avg_logprob: -0.1 }] }, 'segments'), undefined);
  assert.equal(certaintyOf({ certainty: 1, logprobs: [{ logprob: 0 }] }, 'none'), undefined);
});

test('the operator names providers, with a reference in place of a key; the offline one is not there in production', () => {
  const good = { address: 'https://speech.example/v1/', region: 'eu-west', keyRef: 'env:KEY', hears: { model: 'ear', certainty: 'segments' }, speaks: { model: 'mouth', voices: { en: 'calm' } } };
  const read = (speech: unknown): ReturnType<typeof parseOperatorSettings>['speech'] => parseOperatorSettings(JSON.stringify({ speech }), ['env']).speech;
  assert.deepEqual(read({ near: good }), [{ name: 'near', ...good, address: 'https://speech.example/v1' }]);
  assert.deepEqual(parseOperatorSettings('{}', ['env']).speech, []);
  const { hears, speaks } = good;
  for (const [what, speech] of [
    ['a key', { near: { ...good, keyRef: 'sk-very-secret' } }], ['the name of ours', { offline: good }], ['a name with capitals', { Near: good }], ['no address', { near: { hears, speaks } }], ['an address with a query', { near: { ...good, address: 'https://speech.example/v1?key=1' } }],
    ['another protocol', { near: { ...good, address: 'ftp://speech.example' } }], ['another certainty', { near: { ...good, hears: { model: 'ear', certainty: 'yes' } } }], ['no voice', { near: { ...good, speaks: { model: 'mouth', voices: {} } } }], ['something unknown', { near: { ...good, apiKey: 'x' } }], ['a list', []],
  ] as const) assert.throws(() => read(speech), (error: Error) => /operator settings: speech/.test(error.message) && !error.message.includes('sk-very-secret'), what);
  const deps = { transport: async () => Promise.reject(new Error('no')), resolver: async () => [], secrets: { resolve: async () => Promise.reject(new Error('no')), forget: () => undefined }, crypto: cryptoRegistry };
  assert.deepEqual(speakersOf(read({ near: good }), { ...deps, production: true }).map(({ name }) => name), ['near']);
  assert.deepEqual(speakersOf([], { ...deps, production: false }).map(({ name }) => name), ['offline']);
});
