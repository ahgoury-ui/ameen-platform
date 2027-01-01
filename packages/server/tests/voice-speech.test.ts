/** The parts of the voice that need no server: the sound as bytes, what a provider says of its certainty, and the operator's setting. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voiceWords } from '@ameen/channels';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantScope, type SpeechPort } from '@ameen/kernel';
import type { Visit } from '../src/http/enter.js';
import { parseOperatorSettings } from '../src/settings.js';
import { madeUpSound, saidIn } from '../src/voice/offline.js';
import { FIXED_KEPT, createVoice, type VoiceDeps, type VoiceVisits } from '../src/voice/index.js';
import { ONE_CUSTOMER_MINUTES, createMinutes } from '../src/voice/minutes.js';
import { createProofs } from '../src/voice/proof.js';
import { certaintyOf } from '../src/voice/over-http.js';
import { VOICE_PASSES } from '../src/voice/settings.js';
import { speakersOf } from '../src/voice/speakers.js';
import { makeWave, readWave, tone } from '../src/voice/wav.js';

test('a sound is read as one channel of 16 bits at 16 kHz, whole, and nothing else is one', () => {
  const bytes = makeWave(tone(2), { note: new Uint8Array([1, 2, 3]) });
  const wave = readWave(bytes);
  assert.deepEqual([wave?.seconds, wave?.silent, [...(wave?.beside.get('note') ?? [])]], [2, false, [1, 2, 3]]);
  assert.equal(readWave(makeWave(new Int16Array(1600)))?.silent, true);
  const changed = (at: number, value: number): Uint8Array => bytes.map((byte, index) => (index === at ? value : byte));
  for (const [what, at, value] of [['another file', 3, 0x58], ['another kind of file', 8, 0x58], ['two channels', 22, 2], ['8 bits', 34, 8], ['another rate', 25, 0x40], ['another coding', 20, 3], ['another size', 4, 0], ['another chunk length', 16, 200]] as const) assert.equal(readWave(changed(at, value)), undefined, what);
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
  near(certaintyOf({ logprobs: [{ logprob: 0 }] }, 'logprobs'), 1);
  for (const body of [{}, { logprobs: [] }, { logprobs: [{}] }, { logprobs: 'sure' }, { logprobs: [null] }, ...[null, '', '0', '-0.1', [], [0], {}, true, 3, Number.NaN, Number.NEGATIVE_INFINITY].map((logprob) => ({ logprobs: [{ logprob: -0.1 }, { logprob }] }))]) assert.equal(certaintyOf(body, 'logprobs'), undefined, JSON.stringify(body));
  for (const [avg_logprob, no_speech_prob] of [[-0.1, undefined], [-0.1, null], [-0.1, ''], [-0.1, []], [-0.1, '0'], [-0.1, -1], [-0.1, 2], [null, 0], ['', 0], [[], 0], [1, 0]]) {
    assert.equal(certaintyOf({ segments: [{ avg_logprob: -0.1, no_speech_prob: 0 }, { avg_logprob, no_speech_prob }] }, 'segments'), undefined, JSON.stringify([avg_logprob, no_speech_prob]));
  }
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

test('each customer is told what the second person approves that they are told', () => {
  // What passes through the provider, what is kept and what is not, each in the words of the change and in those of the notice.
  const said: Readonly<Record<'en' | 'ar', readonly (readonly [approved: RegExp, told: RegExp])[]>> = {
    en: [[/The sound of what they say/, /What you say is made into text by a speech service/], [/the words of the answers with everything in them, pass through/, /answers that are read aloud to you pass through the same service, with everything in them/], [/keeps no sound/, /sound is not kept by us/], [/text of what was said is kept/, /text is kept and answered like anything you write/], [/has to agree/, /If you agree/]],
    ar: [[/صوت ما يقولونه/, /تحوّل خدمة صوتية ما تقوله إلى نص/], [/وكلمات الإجابات بكل ما فيها/, /تمر الإجابات التي تُقرأ عليك بكل ما فيها عبر الخدمة نفسها/], [/لا تحتفظ المنصة بأي صوت/, /لا نحتفظ بالصوت/], [/يُحفظ نص ما قيل/, /يُحفظ النص ويُجاب عنه مثل أي رسالة تكتبها/], [/وعليه أن يوافق/, /إذا كنت موافقاً/]],
  };
  for (const [locale, claims] of Object.entries(said)) for (const [approved, told] of claims) {
    assert.match(String(VOICE_PASSES[locale]), approved);
    assert.match(voiceWords('notice', locale), told);
  }
});

test('in production no key and no word goes to a public address in the clear', async () => {
  const sent: string[] = [];
  const say = async (address: string, at: string, production: boolean): Promise<unknown> => {
    const [speaker] = speakersOf([{ name: 'near', address, hears: { model: 'ear', certainty: 'none' }, speaks: { model: 'mouth', voices: { en: 'calm' } } }], {
      transport: async ({ url }) => (sent.push(url), { status: 200, headers: {}, body: makeWave(tone(1)) }), resolver: async () => [{ address: at, family: 4 }],
      secrets: { resolve: async () => Promise.reject(new Error('no')), forget: () => undefined }, crypto: cryptoRegistry, production,
    });
    return speaker?.port.speak(tenantScope('demo-shop'), { text: 'x', locale: 'en' });
  };
  await assert.rejects(say('http://speech.example/v1', '93.184.215.20', true), { code: 'unavailable' });
  assert.deepEqual(sent, []);
  await say('https://speech.example/v1', '93.184.215.20', true);
  // A server beside this one, in the operator's own network.
  await say('http://speech.internal/v1', '10.0.0.7', true);
  await say('http://speech.example/v1', '93.184.215.20', false);
  assert.equal(sent.length, 3);
});

/** Counts as the store does. */
const counter = (): VoiceDeps['kv']['increment'] => {
  const counts = new Map<string, number>();
  return async (_scope, _namespace, name, by = 1) => {
    counts.set(name, (counts.get(name) ?? 0) + by);
    return counts.get(name) as number;
  };
};

test('one customer has half an hour of a day, however much the tenant has, and the next day again', async () => {
  let now = 0;
  const limits: string[] = [];
  const scope = tenantScope('demo-shop');
  const { take } = createMinutes({ kv: { increment: counter() }, crypto: cryptoRegistry, now: () => now, onLimit: ({ tenantId }) => void limits.push(tenantId) });
  await take(scope, 'customer:1', ONE_CUSTOMER_MINUTES * 60, 1000);
  for (let time = 0; time < 2; time += 1) await assert.rejects(take(scope, 'customer:1', 1, 1000), { status: 429 });
  assert.deepEqual(limits, ['demo-shop'], 'told once');
  await take(scope, 'customer:2', 60, 1000);
  now = 86_400_000;
  await take(scope, 'customer:1', 60, 1000);
});

test('of a provider that fails nothing it was given is in the log, and a certainty it does not promise is not taken', async () => {
  const logged: unknown[] = [];
  let hear: SpeechPort['hear'] = async () => ({ text: 'yes', certainty: 1 });
  const port: SpeechPort = { features: { hears: true, speaks: true, certainty: false }, hear: (...asked) => hear(...asked), speak: async () => ({ type: 'audio/wav', bytes: new Uint8Array() }) };
  const kept = { version: 1, value: { provider: 'near', minutesPerDay: 60, on: true, changedAt: '' } };
  const voice = createVoice({
    speakers: [{ name: 'near', inside: true, port }],
    kv: { get: async () => kept, increment: counter(), set: async () => 1 }, crypto: cryptoRegistry, clock: { now: () => 0 }, log: (...entry: unknown[]) => void logged.push(entry), requiredConsent: [], mayCallModel: async () => true, keys: { digest: async () => 'hmac-sha-256:x' }, ledger: { append: async () => undefined },
  } as unknown as VoiceDeps).forVisits({ sessions: { check: async () => undefined, agreed: async () => true }, localeOf: () => 'en', onLimit: () => undefined } as unknown as VoiceVisits);
  const visit = { scope: tenantScope('demo-shop'), address: '192.0.2.1', principal: { kind: 'customer', id: 'anonymous', authLevel: 'anonymous' } } as unknown as Visit;
  const body = { sessionId: `s_${'a'.repeat(43)}`, sound: Buffer.from(makeWave(tone(1))).toString('base64') };
  const heard = await voice.listen(visit, body);
  assert.deepEqual([heard['text'], heard['certainty']], ['yes', undefined], 'so it can never be a yes');
  hear = async () => Promise.reject(new Error('could not read: my card is 4111'));
  await assert.rejects(voice.listen(visit, body));
  assert.equal(logged.length, 1);
  assert.equal(JSON.stringify(logged).includes('4111'), false);
});

test('a sentence of ours is asked for once, however many tenants speak; the one that was not wanted for longest makes way', async () => {
  let asked = 0;
  const port: SpeechPort = { features: { hears: true, speaks: true, certainty: true }, hear: async () => ({ text: '' }), speak: async () => ((asked += 1), { type: 'audio/wav', bytes: new Uint8Array() }) };
  let tenant = 0;
  const voice = createVoice({
    speakers: [{ name: 'near', inside: true, port }], kv: { get: async () => ({ version: 1, value: { provider: 'near', minutesPerDay: 60, on: true, changedAt: '' } }), increment: async () => 0 }, crypto: cryptoRegistry, clock: { now: () => 0 }, log: () => undefined, requiredConsent: [], mayCallModel: async () => true, keys: { digest: async () => 'hmac-sha-256:x' },
  } as unknown as VoiceDeps).forVisits({ sessions: { check: async () => undefined, agreed: async () => true }, localeOf: () => 'en', disclosureOf: async () => `notice of tenant ${tenant}`, onLimit: () => undefined } as unknown as VoiceVisits);
  const visit = { scope: tenantScope('demo-shop'), address: '192.0.2.1', principal: { kind: 'customer', id: 'anonymous', authLevel: 'anonymous' } } as unknown as Visit;
  const notice = async (of: number): Promise<number> => {
    tenant = of;
    const before = asked;
    await voice.speak(visit, { sessionId: `s_${'a'.repeat(43)}`, say: 'notice' });
    return asked - before;
  };
  for (let of = 0; of < FIXED_KEPT; of += 1) assert.equal(await notice(of), 1);
  assert.equal(await notice(0), 0, 'kept, and wanted again');
  assert.equal(await notice(FIXED_KEPT), 1);
  assert.deepEqual([await notice(0), await notice(2), await notice(1)], [0, 0, 1], 'only the oldest went');
});

test('when the store fails while a proof is looked up or used up, the message is refused and the proof is not spent', async () => {
  const scope = tenantScope('demo-shop');
  const kept = new Map<string, string>();
  let fails = '';
  const down = (what: string): void => {
    if (fails === what) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the store is down');
  };
  const proofs = createProofs({
    crypto: cryptoRegistry, now: () => 0, keys: { digest: async (_scope: unknown, _purpose: string, value: string) => `hmac-sha-256:${cryptoRegistry.hash('sha-256', value).value}` },
    kv: { get: async (_scope: unknown, _name: string, at: string) => (down('get'), kept.has(at) ? { version: 1, value: kept.get(at) } : undefined), set: async (_scope: unknown, _name: string, at: string, value: string) => (down('set'), void kept.set(at, value)) },
  } as unknown as Parameters<typeof createProofs>[0]);
  const spoken = { sessionId: 's', text: 'yes', certainty: 0.9 };
  const proof = await proofs.make(scope, spoken);
  const check = (): Promise<void> => proofs.check(scope, { sessionId: 's', text: 'yes', heard: { certainty: 0.9 }, proof, idempotencyKey: 'k' }, async () => true);
  for (fails of ['get', 'set']) await assert.rejects(check(), { code: 'unavailable' }, fails);
  assert.equal(kept.size, 0);
  fails = '';
  await check();
  await check();
});
