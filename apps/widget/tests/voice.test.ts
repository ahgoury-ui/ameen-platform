/** Speaking in the widget without a browser: when the microphone is on, what is sent of a sentence, and which question counts as heard. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chat } from '../src/chat.js';
import { Client, type Heard } from '../src/client.js';
import { atSixteen, browserSounds, toBase64, waveOf, type Playing, type Sounds } from '../src/sounds.js';
import { textsFor } from '../src/texts.js';
import { FakeDocument, FakeElement, asDocument, tick } from './fake-dom.js';

const OPENED = { sessionId: 's_1', locale: 'en', disclosure: { text: 'This is an AI system.' }, signedIn: false, requiredConsent: [], voice: { version: '1', notice: 'What you say is made into text.', seconds: 30 } };
const QUESTION = { component: 'confirmation', version: 1, props: {}, fallbackText: 'Cancel order 7?', actions: [{ id: 'confirm', label: 'Confirm', kind: 'confirm', value: { question: 'q1' } }, { id: 'cancel', label: 'Cancel', kind: 'cancel', value: { question: 'q1' } }] };
const answer = (more: object = {}): object => ({ turnId: 'turn_1', status: 'answered', text: 'Hello.', ui: [], ...more });

interface Room {
  readonly document: FakeDocument;
  readonly page: FakeElement;
  readonly asked: { readonly path: string; readonly body: any }[];
  readonly microphone: { on: boolean; asked: number; refused?: boolean; late?: Promise<void> | undefined };
  /** What is played now, and its two ends. */
  readonly played: { readonly sound: string; stopped: boolean; end(): Promise<void> }[];
  readonly timers: { readonly ms: number; readonly work: () => void; gone: boolean }[];
  readonly chat: Chat;
  readonly bar: () => FakeElement;
  press(text: string): Promise<void>;
  /** Agrees, once. */
  agree(): Promise<void>;
  /** Presses, speaks and presses again. */
  say(heard: object, reply?: object): Promise<void>;
  readonly answers: Map<string, (() => Response | Promise<Response>)[]>;
}
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
const refusal = (code: string, status: number): Response => json({ error: { code, message: `about ${code}`, retryable: false } }, status);
const done = (reply: object): Response => new Response(`event: done\ndata: ${JSON.stringify(reply)}\n\n`);

async function room(opened: object = OPENED, sounds = true): Promise<Room> {
  const [document, asked, played, timers]: [FakeDocument, Room['asked'], Room['played'], Room['timers']] = [new FakeDocument(), [], [], []];
  const answers: Room['answers'] = new Map();
  const microphone: Room['microphone'] = { on: false, asked: 0 };
  const next = (path: string, otherwise: () => Response): Response | Promise<Response> => (answers.get(path)?.shift() ?? otherwise)();
  const client = new Client({
    fetch: async (input, init) => {
      const [path, body] = [String(input), JSON.parse(String(init?.body ?? '{}'))];
      asked.push({ path, body });
      if (path === '/v1/disclosure') return json(opened);
      if (path === '/v1/voice/start') return next(path, () => json({ agreed: true, version: '1' }));
      if (path === '/v1/voice/speak') return next(path, () => json({ type: 'audio/wav', sound: body.say ?? `${body.turnId}/${body.part}`, part: body.part ?? 0, parts: 1, whole: false }));
      return next(path, () => refusal('internal', 500));
    },
    token: async () => undefined, newKey: () => `key-${asked.length}`, wait: async () => undefined,
  });
  const box: Sounds = {
    async record() {
      microphone.asked += 1;
      await microphone.late;
      if (microphone.refused) throw new Error('not allowed');
      microphone.on = true;
      const off = (): void => void (microphone.on = false);
      return { drop: off, finish: () => (off(), 'c291bmQ=') };
    },
    async play(sound): Promise<Playing> {
      let ends: () => void = () => undefined;
      const one = { sound, stopped: false, end: async () => (ends(), tick()) };
      played.push(one);
      return { ended: new Promise((resolve) => void (ends = resolve)), stop: () => (one.stopped = true, ends()) };
    },
  };
  const chat = new Chat({ document: asDocument(document), client, onClose: () => undefined, ...(sounds ? { sounds: box } : {}), later: (ms, work) => {
    const timer = { ms, work, gone: false };
    timers.push(timer);
    return () => void (timer.gone = true);
  } });
  await chat.start('en');
  const page = document.body;
  const press = async (text: string): Promise<void> => (page.button(text).click(), tick());
  return {
    document, page, asked, microphone, played, timers, chat, press, answers, bar: () => page.all('section').find(({ className }) => className === 'voice') as FakeElement,
    async agree() {
      await press('Talk');
      await press('I agree');
      played.length = 0;
    },
    async say(heard, reply = answer()) {
      answers.set('/v1/voice/listen', [() => json({ proof: 'proof-of-it', ...heard })]);
      answers.set('/v1/chat/stream', [() => done(reply)]);
      await press('Talk');
      await press('Stop and send');
    },
  };
}
/** What was said of the words, beside the proof, which always goes back as it came. */
function heardIn(asked: Room['asked']): Omit<Heard, 'proof'> {
  const { proof, ...rest } = asked.findLast(({ path }) => path === '/v1/chat/stream')?.body.input.heard as Heard;
  assert.equal(proof, 'proof-of-it');
  return rest;
}
const barText = ({ bar }: Room): string => bar().all('p').map(({ textContent }) => textContent).join('');

test('without voice at the tenant, or without a microphone in the browser, nothing of it is there', async () => {
  const { voice: _none, ...without } = OPENED;
  for (const one of [await room(without), await room(OPENED, false)]) assert.equal(one.bar().attributes.get('data-state'), 'none');
  assert.equal((await room()).bar().attributes.get('data-state'), 'idle');
});

test('the first press tells what happens to the sound and records nothing; only after “I agree” is the microphone asked for', async () => {
  const one = await room();
  await one.press('Talk');
  assert.ok(one.page.textContent.includes(OPENED.voice.notice));
  assert.deepEqual([one.played.map(({ sound }) => sound), one.microphone.asked], [['notice'], 0]);
  await one.press('Not now');
  assert.equal(one.played[0]?.stopped, true);
  assert.equal(one.asked.some(({ path }) => path === '/v1/voice/start'), false);
  await one.press('Talk');
  assert.equal(one.microphone.asked, 0, 'not now is not yes');
  await one.press('I agree');
  assert.deepEqual(one.asked.at(-1), { path: '/v1/voice/start', body: { sessionId: 's_1', version: '1' } });
  assert.equal(one.microphone.asked, 0, 'and it is still off until the next press');
  await one.press('Talk');
  assert.deepEqual([one.microphone.on, one.page.button('Stop and send').attributes.get('aria-pressed'), barText(one)], [true, 'true', textsFor('en').micOn]);
});

test('what was understood stands in the conversation and goes the way of a message; the answer is written and spoken', async () => {
  const one = await room();
  await one.agree();
  await one.say({ text: 'where is my order', certainty: 0.9 }, answer({ text: 'It is on its way.' }));
  assert.equal(one.microphone.on, false);
  assert.deepEqual(one.asked.find(({ path }) => path === '/v1/voice/listen')?.body, { sessionId: 's_1', locale: 'en', sound: 'c291bmQ=' });
  assert.deepEqual(one.asked.find(({ path }) => path === '/v1/chat/stream')?.body.input, { kind: 'text', text: 'where is my order', heard: { proof: 'proof-of-it', certainty: 0.9 } });
  assert.match(one.page.textContent, /where is my orderIt is on its way\./);
  assert.deepEqual(one.played.map(({ sound }) => sound), ['turn_1/0']);
  const [field] = one.document.body.all('textarea') as [FakeElement];
  field.value = 'and the other';
  one.answers.set('/v1/chat/stream', [() => done(answer({ turnId: 'turn_2', text: 'That too.' }))]);
  field.dispatch('keydown', { key: 'Enter' });
  await tick();
  assert.equal(one.played[0]?.stopped, true);
  assert.equal(one.played.length, 1, 'what was written is answered in writing');
});

test('a question counts as heard only when it was spoken to its end; who talks into it has not heard it', async () => {
  const one = await room();
  await one.agree();
  await one.say({ text: 'cancel order 7', certainty: 0.9 }, answer({ status: 'needs_confirmation', text: 'Cancel order 7?', ui: [QUESTION] }));
  await one.say({ text: 'yes', certainty: 0.9 }, answer({ turnId: 'turn_2', status: 'needs_confirmation', text: 'Cancel order 7?', ui: [QUESTION] }));
  assert.equal(one.played[0]?.stopped, true, 'pressing to talk ends the speaking');
  assert.deepEqual(heardIn(one.asked), { certainty: 0.9 }, 'it was cut off');
  await one.played.at(-1)?.end();
  await one.say({ text: 'yes' }, answer({ turnId: 'turn_3' }));
  assert.deepEqual(heardIn(one.asked), { after: 'q1' });
  await one.played.at(-1)?.end();
  await one.say({ text: 'yes', certainty: 1 });
  assert.deepEqual(heardIn(one.asked), { certainty: 1 }, 'the question before the last answer is over');
});

test('the first word ends the speaking at once; an answer that was cut off leaves no earlier question as heard, and nothing is said into the open microphone', async () => {
  const one = await room();
  await one.agree();
  await one.say({ text: 'cancel order 7' }, answer({ status: 'needs_confirmation', ui: [QUESTION] }));
  await one.press('Talk');
  assert.deepEqual([one.played[0]?.stopped, one.microphone.on], [true, true]);
  one.chat.quiet();
  await one.say({ text: 'what' }, answer({ turnId: 'turn_2', status: 'needs_confirmation', ui: [QUESTION] }));
  await one.played.at(-1)?.end();
  one.answers.set('/v1/voice/speak', [() => json({ sound: 'first', part: 0, parts: 2, whole: false })]);
  await one.say({ text: 'where is it' }, answer({ turnId: 'turn_3' }));
  await one.say({ text: 'yes' }, answer({ turnId: 'turn_4' }));
  assert.deepEqual(heardIn(one.asked), {}, 'another answer had come');
  one.answers.set('/v1/voice/speak', [() => json({ sound: 'first', part: 0, parts: 2, whole: false })]);
  await one.say({ text: 'tell me everything' }, answer({ turnId: 'turn_5' }));
  await one.played.at(-1)?.end();
  await one.press('Talk');
  const [before, spoken] = [one.played.length, one.asked.filter(({ path }) => path === '/v1/voice/speak').length];
  assert.equal(one.page.button('Go on').attributes.get('data-shown'), 'false');
  await one.press('Go on');
  assert.deepEqual([one.played.length, one.asked.filter(({ path }) => path === '/v1/voice/speak').length], [before, spoken]);
  one.answers.set('/v1/voice/listen', [() => json({ text: 'go on', means: 'go_on' })]);
  await one.press('Stop and send');
  assert.equal(one.played.length, before + 1, 'and the rest is still there to be said');
});

test('a question in more parts is heard when the last of them ended; other answers wait after the first', async () => {
  const one = await room();
  await one.agree();
  const parts = (whole: boolean) => async (): Promise<Response> => json({ sound: `part ${one.played.length}`, part: one.played.length, parts: 2, whole });
  one.answers.set('/v1/voice/speak', [parts(true), parts(true)]);
  await one.say({ text: 'cancel order 7' }, answer({ status: 'needs_confirmation', ui: [QUESTION] }));
  await one.played[0]?.end();
  assert.equal(one.played.length, 2);
  await one.say({ text: 'yes' });
  assert.deepEqual(heardIn(one.asked), {}, 'the second part was cut off');

  one.played.length = 0;
  one.answers.set('/v1/voice/speak', [parts(false), parts(false)]);
  await one.say({ text: 'tell me everything' });
  assert.equal(one.page.button('Go on').attributes.get('data-shown'), 'false');
  await one.played[0]?.end();
  assert.equal(one.page.button('Go on').attributes.get('data-shown'), 'true');
  const turns = one.asked.filter(({ path }) => path === '/v1/chat/stream').length;
  one.answers.set('/v1/voice/listen', [() => json({ text: 'go on', means: 'go_on' })]);
  await one.press('Talk');
  await one.press('Stop and send');
  assert.equal(one.played.length, 2, 'the rest is said');
  assert.equal(one.asked.filter(({ path }) => path === '/v1/chat/stream').length, turns, 'and it is no message');
});

test('the microphone goes off when the chat is hidden, at the longest time, and when it is given too late', async () => {
  const one = await room();
  await one.agree();
  await one.press('Talk');
  one.chat.quiet();
  assert.equal(one.microphone.on, false);
  assert.equal(one.asked.some(({ path }) => path === '/v1/voice/listen'), false, 'what was said until then is let go of');
  await one.press('Talk');
  const limit = one.timers.findLast(({ ms }) => ms === 30_000);
  one.answers.set('/v1/voice/listen', [() => json({ text: '' })]);
  limit?.work();
  await tick();
  assert.equal(one.microphone.on, false);
  assert.match(one.page.textContent, /Nothing was heard/);

  let give = (): void => undefined;
  one.microphone.late = new Promise((resolve) => void (give = () => resolve(undefined)));
  await one.press('Talk');
  one.chat.quiet();
  give();
  await tick();
  assert.equal(one.microphone.on, false, 'it was hidden while the browser asked');

  let understood = (_: Response): void => undefined;
  one.microphone.late = undefined;
  one.answers.set('/v1/voice/listen', [() => new Promise<Response>((resolve) => void (understood = resolve))]);
  await one.press('Talk');
  await one.press('Stop and send');
  one.chat.quiet();
  understood(json({ text: 'pay everything', certainty: 1 }));
  await tick();
  assert.equal(one.asked.some(({ path }) => path === '/v1/chat/stream'), false, 'nothing is sent for somebody who closed the chat');
});

test('its own close button and Escape turn the microphone off at once, whether or not the page around it answers', async () => {
  for (const close of [(one: Room) => one.page.all('button').find(({ className }) => className === 'close')?.click(), (one: Room) => one.document.dispatch('keydown', { key: 'Escape' })]) {
    const one = await room();
    await one.agree();
    await one.press('Talk');
    assert.equal(one.microphone.on, true);
    close(one);
    assert.equal(one.microphone.on, false);
  }
});

test('whatever fails once the browser gave the microphone, it does not stay on', async () => {
  for (const [what, fails] of [['the recorder is not loaded', 'module'], ['the recorder is not made', 'node'], ['the sound has no source', 'source']] as const) {
    let stopped = 0;
    const boom = (): never => {
      throw new Error(what);
    };
    const window = {
      navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => (stopped += 1) }] }) } },
      AudioContext: class {
        state = 'running';
        audioWorklet = { addModule: async () => (fails === 'module' ? boom() : undefined) };
        createMediaStreamSource = () => (fails === 'source' ? boom() : { connect: () => undefined, disconnect: () => undefined });
      },
      AudioWorkletNode: class {
        port = { onmessage: null };
        constructor() {
          if (fails === 'node') boom();
        }
      },
    } as unknown as Window & typeof globalThis;
    await assert.rejects(browserSounds(window)?.record() as Promise<unknown>, new RegExp(what));
    assert.equal(stopped, 1, what);
  }
});

test('answers are not read aloud when the customer does not want it, and nothing is lost by that', async () => {
  const one = await room();
  await one.agree();
  await one.press('Do not read answers aloud');
  await one.say({ text: 'cancel order 7', certainty: 1 }, answer({ status: 'needs_confirmation', text: 'Cancel order 7?', ui: [QUESTION] }));
  assert.equal(one.played.length, 0);
  assert.match(one.page.textContent, /Cancel order 7\?/);
  await one.say({ text: 'yes', certainty: 1 });
  assert.deepEqual(heardIn(one.asked), { certainty: 1 }, 'nothing was heard, so there is the button');
});

test('a slow answer is bridged with one sentence; a person\'s message is announced and not spoken', async () => {
  const one = await room();
  await one.agree();
  let give = (_: Response): void => undefined;
  one.answers.set('/v1/voice/listen', [() => json({ text: 'slow' })]);
  one.answers.set('/v1/chat/stream', [() => new Promise<Response>((resolve) => void (give = resolve))]);
  await one.press('Talk');
  await one.press('Stop and send');
  assert.equal(one.page.button('Talk').disabled, true, 'one thing after the other');
  one.timers.findLast(({ ms }) => ms === 3500)?.work();
  await tick();
  assert.deepEqual(one.played.map(({ sound }) => sound), ['working']);
  give(done(answer({ handoff: { state: 'taken', messages: [{ id: 'm1', at: '2027-01-01T10:00:00.000Z', from: 'person', name: 'Sam', text: 'My own words.' }] } })));
  await tick();
  assert.equal(one.played[0]?.stopped, true, 'the answer comes before the end of the sentence');
  assert.match(one.page.textContent, /My own words\./);
  assert.equal(one.played.some(({ sound }) => sound.includes('own words')), false);
});

test('what fails is told in writing, and one writes on: no microphone, nothing understood, no more minutes, turned off', async () => {
  const texts = textsFor('en');
  const one = await room();
  await one.agree();
  one.microphone.refused = true;
  await one.press('Talk');
  assert.ok(one.page.textContent.includes(texts.noMicrophone));
  one.microphone.refused = false;
  for (const [response, told] of [[refusal('internal', 500), texts.notHeard], [refusal('rate_limited', 429), texts.noVoice], [refusal('consent_missing', 403), 'about consent_missing'], [refusal('not_found', 404), texts.noVoice]] as const) {
    one.answers.set('/v1/voice/listen', [() => response]);
    await one.press('Talk');
    await one.press('Stop and send');
    assert.equal(one.page.all('article').at(-1)?.textContent, told);
    assert.equal(one.page.all('article').at(-1)?.attributes.get('role'), 'alert');
  }
  assert.equal(one.bar().attributes.get('data-state'), 'none', 'where it was turned off it is gone');
  assert.equal(one.page.button('Send').disabled, false);
});

test('words the server does not have as heard are asked for again, in the language of the chat; the same answer to something typed is told as it comes', async () => {
  for (const locale of ['en', 'ar']) {
    const one = await room({ ...OPENED, locale });
    const texts = textsFor(locale);
    await one.press(texts.talk);
    await one.press(texts.agree);
    one.answers.set('/v1/chat/stream', [() => refusal('conflict', 409)]);
    one.answers.set('/v1/voice/listen', [() => json({ text: 'yes', certainty: 0.9, proof: 'proof-of-it' })]);
    await one.press(texts.talk);
    await one.press(texts.endTalk);
    assert.equal(one.page.all('article').at(-1)?.textContent, texts.sayAgain);
  }
  assert.notEqual(textsFor('en').sayAgain, textsFor('ar').sayAgain);
});

test('sound is brought to 16 kHz without losing its loudness or its length, as the server reads it', () => {
  const second = Float32Array.from({ length: 48_000 }, (_none, at) => 0.5 * Math.sin((2 * Math.PI * 440 * at) / 48_000));
  for (const [rate, samples] of [[48_000, second], [44_100, second.subarray(0, 44_100)], [16_000, second.subarray(0, 16_000)]] as const) {
    const made = atSixteen(samples, rate);
    assert.ok(Math.abs(made.length - 16_000) <= 1, String(rate));
    assert.ok(Math.abs(Math.max(...made) - 16_383) < 300, String(Math.max(...made)));
  }
  assert.deepEqual([...atSixteen(new Float32Array([2, -2]), 16_000)], [32_767, -32_767]);
  const bytes = waveOf(new Int16Array([1, -1]));
  assert.equal(Buffer.from(toBase64(bytes), 'base64').compare(Buffer.from(bytes)), 0);
  assert.deepEqual([bytes.length, Buffer.from(bytes).subarray(44).readInt16LE(2)], [48, -1]);
});
