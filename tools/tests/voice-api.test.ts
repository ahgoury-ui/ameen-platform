/** Speaking over the public API: who may, what is agreed to first, what is kept, and that nothing is said but what was answered. Decision 0125. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, platformScope, tenantScope, type JsonObject } from '@ameen/kernel';
import { figuresOf, voiceWords } from '@ameen/channels';
import type { TransportRequest } from '@ameen/action-gateway';
import { sessionsSource } from '../../packages/server/src/sessions.js';
import type { StoreAdapter } from '@ameen/store';
import { SHOP, inTenant, soundOf, turnOn, voiceTalker, wordsIn } from './voice-kit.js';
import { key, worldOf, type World } from './server-helpers.js';

const scope = tenantScope(SHOP);
const CANCEL = 'orders.cancel_order';
const executed = async (world: World): Promise<number> => (await world.outcomes(SHOP, CANCEL)).filter((outcome) => outcome === 'executed').length;
const actor = { kind: 'staff', id: 'demo-admin' } as const;

test('nobody can speak before the tenant turned it on, and the page then has no microphone', async (t) => {
  const world = await worldOf(t);
  const session = await world.session(SHOP);
  const policy = async (): Promise<string> => String((await world.call(SHOP, '/widget')).headers['permissions-policy']);
  assert.equal((await world.call(SHOP, '/v1/disclosure', { body: {} })).json.voice, undefined);
  assert.match(await policy(), /^microphone=\(\)/);
  for (const [path, body] of [['start', { version: '1' }], ['listen', { sound: soundOf({ text: 'hello' }) }], ['speak', { say: 'notice' }]] as const) {
    assert.equal((await world.call(SHOP, `/v1/voice/${path}`, { body: { sessionId: session, ...body } })).status, 404, path);
  }
  await turnOn(world);
  assert.deepEqual((await world.call(SHOP, '/v1/disclosure', { body: {} })).json.voice, { version: '1', notice: voiceWords('notice', 'en'), seconds: 30 });
  assert.match(await policy(), /^microphone=\(self\)/);
  await world.server.modules.voice.settings.off(scope, { actor, reason: 'test' });
  assert.match(await policy(), /^microphone=\(\)/);
  assert.equal((await world.call(SHOP, '/v1/voice/speak', { body: { sessionId: session, say: 'notice' } })).status, 404);
});

test('nothing is heard before the notice was agreed to in that very session, and the agreement is on record', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const { post, session } = await voiceTalker(world, { agrees: false });
  const notice = await post('/v1/voice/speak', { say: 'notice' });
  const disclosure = (await world.call(SHOP, '/v1/disclosure', { body: {} })).json.disclosure.text as string;
  assert.ok(wordsIn(notice).startsWith(disclosure), 'first that an automated assistant answers');
  assert.ok(wordsIn(notice).endsWith(voiceWords('notice', 'en')));

  const refused = await post('/v1/voice/listen', { sound: soundOf({ text: 'where is my order' }) });
  assert.deepEqual([refused.status, refused.json.error.code], [403, 'consent_missing']);
  assert.equal((await post('/v1/voice/start', { version: '0' })).status, 409, 'words that were not shown');
  assert.deepEqual((await post('/v1/voice/start', { version: '1' })).json, { agreed: true, version: '1' });
  assert.equal((await post('/v1/voice/start', { version: '1' })).status, 200);
  assert.equal((await world.ledger(SHOP, 'voice.notice.accepted')).length, 1, 'once');
  assert.equal((await post('/v1/voice/listen', { sound: soundOf({ text: 'where is my order', certainty: 0.9 }) })).json.text, 'where is my order');
  const other = await world.session(SHOP);
  assert.notEqual(other, session);
  assert.equal((await world.call(SHOP, '/v1/voice/listen', { body: { sessionId: other, sound: soundOf({ text: 'x' }) } })).status, 403, 'another session agreed to nothing');
});

test('the agreement holds for as long as the session, and an erasure in the moment of agreeing leaves nothing of it', async (t) => {
  let ahead = 0;
  let meanwhile: (() => Promise<unknown>) | undefined;
  const wrapStore = (store: StoreAdapter): StoreAdapter => {
    const { kv } = store.storage;
    const set: typeof kv.set = async (...asked) => {
      const run = asked[1] === 'server.sessions' ? meanwhile : undefined;
      if (run) meanwhile = undefined;
      await run?.();
      return kv.set(...asked);
    };
    return { ...store, storage: { ...store.storage, kv: { ...kv, set } } };
  };
  const world = await worldOf(t, { server: { clock: { now: () => Date.now() + ahead }, wrapStore } });
  await turnOn(world);
  const known = await voiceTalker(world);
  ahead = 2 * 3_600_000;
  await world.server.modules.mode.refresh();
  for (let time = 0; time < 2; time += 1) assert.equal((await known.post('/v1/voice/listen', { sound: soundOf({ text: 'hello' }) })).status, 200, 'the time of the session was moved, and the agreement stayed');
  ahead = 0;

  const erased = await voiceTalker(world, { token: world.token(SHOP, 'cust-902'), agrees: false });
  const source = sessionsSource({ storage: world.server.modules.store.storage, crypto: cryptoRegistry });
  meanwhile = async () => source.erase?.(scope, 'cust-902');
  assert.equal((await erased.post('/v1/voice/start', { version: '1' })).status, 404);
  assert.deepEqual(await source.collect(scope, 'cust-902'), []);
});

test('a customer who signed in is heard only with the consents the operator demands', async (t) => {
  const world = await worldOf(t, { server: { settings: { requiredConsent: ['service'] } } });
  await turnOn(world);
  const token = world.token(SHOP, 'cust-1');
  const { consent } = world.server.modules.trust;
  if (!(await consent.activeVersion(scope, 'service'))) {
    await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use your data to serve you.' }, actor });
    await consent.activateVersion(scope, { purpose: 'service', version: '1', actor: { kind: 'staff', id: 'demo-other' } });
  }
  const { version } = (await consent.activeVersion(scope, 'service')) as { version: string };
  const talker = await voiceTalker(world, { token, agrees: false });
  assert.equal((await talker.post('/v1/voice/start', { version: '1' })).status, 403);
  await consent.grant(scope, { subjectId: 'cust-1', purpose: 'service', version, locale: 'en', channel: 'web' });
  assert.equal((await talker.post('/v1/voice/start', { version: '1' })).status, 200);
  assert.equal((await talker.post('/v1/voice/listen', { sound: soundOf({ text: 'hello' }) })).status, 200);
  const { turnId } = (await talker.speak({ text: 'where is my order DS-20417', certainty: 0.9 })).json;
  await consent.withdraw(scope, { subjectId: 'cust-1', purpose: 'service' });
  assert.equal((await talker.post('/v1/voice/listen', { sound: soundOf({ text: 'hello' }) })).status, 403, 'and not after it was withdrawn');
  for (const body of [{ turnId }, { say: 'working' }]) assert.equal((await talker.post('/v1/voice/speak', body)).status, 403, 'nor is an answer of theirs given to the provider');
});

test('an action by voice: read back, asked, and done only for a plain yes to the question that was heard to its end', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const talker = await voiceTalker(world, { token: world.token(SHOP, 'cust-1') });
  const asked = await talker.speak({ text: 'cancel order DS-20417', certainty: 0.95 });
  assert.equal(asked.json.status, 'needs_confirmation');
  assert.match(asked.spoken, /D S, 2 0 4 1 7/);
  const question = talker.question();
  assert.ok(question);

  // Each of these is no yes: a hum, an "ok" in the middle, one that began while the assistant spoke, one that was heard badly, one nobody knows how surely.
  const again = await talker.speak({ text: 'ok', certainty: 0.99 }, { after: question });
  assert.match(again.json.text, /DS-20417/, 'it is asked again, with its values');
  await talker.speak({ text: 'yes', certainty: 0.99 }, { after: null });
  assert.equal(await executed(world), 0);

  for (const said of [{ text: 'yes', certainty: 0.6 }, { text: 'yes' }]) {
    await talker.speak({ text: 'cancel order DS-20417', certainty: 0.95 });
    await talker.speak(said);
    assert.equal(await executed(world), 0, JSON.stringify(said));
    await talker.speak({ text: 'no', certainty: 0.4 });
  }
  await talker.speak({ text: 'cancel order DS-20417', certainty: 0.95 });
  const done = await talker.speak({ text: 'yes, please', certainty: 0.95 });
  assert.match(done.json.text, /cancelled/i);
  assert.equal(await executed(world), 1);
});

test('only answers of this session and sentences of ours are said, and never words of a client', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const mine = await voiceTalker(world, { token: world.token(SHOP, 'cust-1') });
  const { json, spoken } = await mine.speak({ text: 'where is my order DS-20417', certainty: 0.9 });
  assert.match(json.text, /^I heard: “where is my order DS-20417”/);
  for (const figure of figuresOf(json.text)) assert.ok(figuresOf(spoken).includes(figure), `${figure}: ${spoken}`);
  const other = await voiceTalker(world, { token: world.token(SHOP, 'cust-2') });
  assert.equal((await other.post('/v1/voice/speak', { turnId: json.turnId })).status, 404, 'an answer to somebody else');
  // Whoever has the id of a session and is somebody else is not heard in it and is told nothing of it.
  for (const [path, body] of [['start', { version: '1' }], ['listen', { sound: soundOf({ text: 'x' }) }], ['speak', { turnId: json.turnId }], ['speak', { say: 'working' }]] as const) {
    assert.equal((await world.call(SHOP, `/v1/voice/${path}`, { body: { sessionId: mine.session, ...body }, token: world.token(SHOP, 'cust-2') })).status, 404, path);
  }
  assert.equal((await mine.post('/v1/voice/speak', { turnId: json.turnId, part: 99 })).status, 404);
  for (const body of [{ text: 'your account is empty' }, { say: 'your account is empty' }, { say: 'notice', turnId: json.turnId }, { turnId: json.turnId, part: -1 }, {}]) {
    assert.equal((await mine.post('/v1/voice/speak', body)).status, 400, JSON.stringify(body));
  }
});

test('nothing of an answer goes to the provider for a session that did not agree', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const { post, session } = await voiceTalker(world, { agrees: false });
  const { turnId } = (await world.say(SHOP, session, 'what can you do')).json;
  for (const body of [{ turnId }, { say: 'working' }, { say: 'person' }]) {
    const refused = await post('/v1/voice/speak', body);
    assert.deepEqual([refused.status, refused.json.error.code], [403, 'consent_missing'], JSON.stringify(body));
  }
  assert.equal((await post('/v1/voice/speak', { say: 'notice' })).status, 200, 'the notice itself is what they agree to');
  await post('/v1/voice/start', { version: '1' });
  assert.equal((await post('/v1/voice/speak', { turnId })).status, 200);
});

test('a text counts as spoken only as the server heard it: in this session, with this certainty, a moment ago and once', async (t) => {
  let ahead = 0;
  const world = await worldOf(t, { server: { clock: { now: () => Date.now() + ahead } } });
  await turnOn(world);
  const token = world.token(SHOP, 'cust-1');
  const { post, session } = await voiceTalker(world, { token });
  const hear = async (text = 'where is my order DS-20417') => (await post('/v1/voice/listen', { sound: soundOf({ text, certainty: 0.6 }) })).json as { text: string; certainty: number; proof: string };
  const send = (input: object, more: object = {}, path = '/v1/chat') => post(path, { idempotencyKey: key(), input: { kind: 'text', ...input }, ...more });
  const { text, certainty, proof } = await hear();
  const refused = async (what: string, input: object, more?: object): Promise<void> => assert.ok([400, 409].includes((await send(input, more)).status), what);
  await refused('no proof', { text, heard: { certainty } });
  await refused('nothing but that it was spoken', { text: 'your account is empty', heard: {} });
  await refused('a made-up proof', { text, heard: { certainty, proof: proof.replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')) } });
  await refused('another text', { text: 'your account is empty', heard: { certainty, proof } });
  await refused('more certainty', { text, heard: { certainty: 1, proof } });
  await refused('no certainty', { text, heard: { proof } });
  await refused('as a stream', { text, heard: { certainty: 1, proof } });
  assert.equal((await send({ text, heard: { certainty: 1, proof } }, {}, '/v1/chat/stream')).status, 409);
  const other = await voiceTalker(world, { token });
  assert.equal((await other.post('/v1/chat', { idempotencyKey: key(), input: { kind: 'text', text, heard: { certainty, proof } } })).status, 409, 'another session');
  assert.notEqual(other.session, session);

  const same = { idempotencyKey: key() };
  const first = await send({ text, heard: { certainty, proof } }, same);
  assert.match(first.json.text, /^I heard: “where is my order DS-20417”/);
  assert.equal((await send({ text, heard: { certainty, proof } })).status, 409, 'not a second message');
  ahead = 3 * 60_000;
  await world.server.modules.mode.refresh();
  assert.equal((await send({ text, heard: { certainty, proof } }, same)).json.turnId, first.json.turnId, 'the same message again is its answer, also later');
  const late = await hear();
  ahead += 3 * 60_000;
  await world.server.modules.mode.refresh();
  await refused('too late', { text: late.text, heard: { certainty: late.certainty, proof: late.proof } });
  await refused('too late, and the time changed', { text: late.text, heard: { certainty: late.certainty, proof: late.proof.replace(/^\d+/, String(Date.now() + ahead + 60_000)) } });
  const twice = await hear();
  const both = await Promise.all([1, 2].map(() => send({ text: twice.text, heard: { certainty: twice.certainty, proof: twice.proof } })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], 'one of two at the same moment');
  const last = await hear();
  await world.server.modules.voice.settings.off(scope, { actor, reason: 'test' });
  await refused('voice was turned off', { text: last.text, heard: { certainty: last.certainty, proof: last.proof } });
  assert.equal((await send({ text })).status, 200, 'typed it is typed');
  assert.equal((await send({ text, heard: { certainty, proof } }, same)).json.turnId, first.json.turnId, 'what was taken has its answer');
});

test('where voice is off, that is found out before a sound is read', async (t) => {
  const world = await worldOf(t);
  const session = await world.session(SHOP);
  // The body never comes: whoever waited for it would answer 408 after a long time.
  const answer = await world.call(SHOP, '/v1/voice/listen', { body: `{"sessionId":"${session}"`, headers: { 'content-type': 'application/json', 'content-length': '1300000' } });
  assert.equal(answer.status, 404);
});

test('what is no sound of this form, too long or silent goes to nobody', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const { post } = await voiceTalker(world);
  const listen = async (sound: string): Promise<number> => (await post('/v1/voice/listen', { sound })).status;
  const good = Buffer.from(soundOf({ text: 'hello' }), 'base64');
  assert.equal(await listen(good.toString('base64')), 200);
  assert.equal(await listen(good.subarray(0, -2).toString('base64')), 400, 'cut off');
  assert.equal(await listen(Buffer.from('not a sound at all').toString('base64')), 400);
  assert.equal(await listen('%%%%'), 400);
  assert.equal(await listen(soundOf({ text: 'hello' }, 32)), 413);
  // Only said to be so long: whoever sends all of it may find the line cut before the answer is read.
  assert.equal((await world.call(SHOP, '/v1/voice/listen', { body: { sound: 'AAAA' }, headers: { 'content-length': '1500000' } })).status, 413, 'refused by its size before it is read');
  const silent = Buffer.from(good);
  silent.fill(0, good.indexOf('data') + 8);
  assert.deepEqual((await post('/v1/voice/listen', { sound: silent.toString('base64') })).json, { text: '' }, 'the provider would have heard “hello”');
});

test('minutes are counted for one customer and for the tenant, and when they are used up writing goes on', async (t) => {
  const world = await worldOf(t);
  await turnOn(world, { provider: 'offline', minutesPerDay: 1 });
  const token = world.token(SHOP, 'cust-1');
  const { post, session } = await voiceTalker(world, { token });
  const sound = soundOf({ text: 'hello', certainty: 0.9 }, 25);
  assert.deepEqual([(await post('/v1/voice/listen', { sound })).status, (await post('/v1/voice/listen', { sound })).status], [200, 200]);
  const over = await post('/v1/voice/listen', { sound });
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers['retry-after']) > 60);
  assert.equal((await world.say(SHOP, session, 'where is my order DS-20417', { token })).status, 200);
  assert.deepEqual((await world.ledger(SHOP, 'server.limit.reached')).map(({ data }) => data['limit']), ['voice']);
  assert.equal((await (await voiceTalker(world, { token: world.token(SHOP, 'cust-2') })).post('/v1/voice/listen', { sound })).status, 429, 'and for the tenant together');
});

test('nobody is heard while the tenant is stopped or in safe mode', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const { post } = await voiceTalker(world);
  for (const mode of ['safe', 'stopped'] as const) {
    await world.server.modules.runtime.switches.set(scope, { mode, by: actor, reason: 'test' });
    assert.equal((await post('/v1/voice/listen', { sound: soundOf({ text: 'hello' }) })).status, 404, mode);
    assert.equal((await post('/v1/voice/speak', { say: 'working' })).status, 404, mode);
  }
});

test('the sound is kept nowhere, and what is new about a person is given out and erased with their session', async (t) => {
  let raw: StoreAdapter | undefined;
  const world = await worldOf(t, { server: { wrapStore: (store) => (raw = store) } });
  await turnOn(world);
  const token = world.token(SHOP, 'cust-901');
  const talker = await voiceTalker(world, { token });
  const { json } = await talker.speak({ text: 'where is my order DS-20417', certainty: 0.9 });
  const { storage } = raw as StoreAdapter;
  const found: unknown[] = [];
  for (const name of (await storage.holdings.list(scope, 'kv', { limit: 1000 })).items) found.push(name, (await storage.kv.list(scope, name, { limit: 1000 })).items);
  for (const name of (await storage.holdings.list(scope, 'documents', { limit: 1000 })).items) found.push(name, (await storage.documents.query(scope, name, { limit: 1000 })).items);
  const kept = JSON.stringify([found, world.log]);
  const heard = soundOf({ text: 'where is my order DS-20417', certainty: 0.9 });
  const said = (await talker.post('/v1/voice/speak', { turnId: json.turnId })).json.sound as string;
  for (const sound of [heard, said]) assert.equal(kept.includes(sound.slice(400, 480)), false);
  assert.equal(kept.includes('RIFF') || kept.includes('UklGR'), false);
  assert.equal(JSON.stringify(world.log).includes('DS-20417'), false);

  const source = sessionsSource({ storage: world.server.modules.store.storage, crypto: cryptoRegistry });
  assert.ok(((await source.collect(scope, 'cust-901')) as JsonObject[]).some((entry) => typeof entry['agreedToSpeakAt'] === 'string'));
  await source.erase?.(scope, 'cust-901');
  assert.equal((await talker.post('/v1/voice/listen', { sound: heard })).status, 404);
});

test('a provider over HTTP: what it is sent, what it may not know, and what becomes of its failures', async (t) => {
  const sent: TransportRequest[] = [];
  let reply: { status: number; body: Uint8Array | string } = { status: 200, body: JSON.stringify({ text: ' where is my order DS-20417 ', logprobs: [{ token: 'a', logprob: -0.02 }, { token: 'b', logprob: -0.08 }] }) };
  const world = await worldOf(t, {
    server: {
      environment: { SPEECH_KEY: 'key-of-the-operator' },
      settings: { speech: { near: { address: 'https://93.184.215.20/v1', region: 'eu-west', keyRef: 'env:SPEECH_KEY', hears: { model: 'ear-1', certainty: 'logprobs' }, speaks: { model: 'mouth-1', voices: { en: 'calm', ar: 'warm' } } } } },
      transport: async (request) => {
        sent.push(request);
        return { status: reply.status, headers: {}, body: typeof reply.body === 'string' ? new TextEncoder().encode(reply.body) : reply.body };
      },
    },
  });
  await turnOn(world, { provider: 'near', minutesPerDay: 60 });
  const token = world.token(SHOP, 'cust-private-id');
  const talker = await voiceTalker(world, { token });
  const heard = await talker.post('/v1/voice/listen', { sound: soundOf({ text: 'whatever' }) });
  assert.deepEqual([heard.json.text, heard.json.certainty], ['where is my order DS-20417', Math.exp(-0.05)]);
  const [first] = sent as [TransportRequest];
  assert.deepEqual([first.url, first.method, first.headers['authorization']], ['https://93.184.215.20/v1/audio/transcriptions', 'POST', 'Bearer key-of-the-operator']);
  const boundary = /^multipart\/form-data; boundary=(part-[\w-]{20,})$/.exec(first.headers['content-type'] ?? '')?.[1] as string;
  const form = await new Response(first.bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }).formData();
  assert.deepEqual(['model', 'language', 'response_format', 'include[]'].map((name) => form.get(name)), ['ear-1', 'en', 'json', 'logprobs']);
  assert.equal(Buffer.from(await (form.get('file') as File).arrayBuffer()).toString('base64'), soundOf({ text: 'whatever' }));
  for (const secret of [SHOP, 'cust-private-id', talker.session]) assert.equal(Buffer.from(first.bytes as Uint8Array).toString('latin1').includes(secret), false, secret);

  reply = { status: 200, body: Buffer.from(soundOf({ text: 'spoken' }), 'base64') };
  assert.equal(wordsIn(await talker.post('/v1/voice/speak', { say: 'working', locale: 'ar' })), 'spoken');
  assert.deepEqual(JSON.parse(sent.at(-1)?.body ?? ''), { model: 'mouth-1', voice: 'warm', input: voiceWords('working', 'ar'), response_format: 'wav' });
  const before = sent.length;
  await talker.post('/v1/voice/speak', { say: 'working', locale: 'ar' });
  assert.equal(sent.length, before, 'our own sentences are asked for once');

  for (const bad of [{ status: 500, body: 'where is my order' }, { status: 200, body: '<html>' }, { status: 200, body: '{"answer":"I cancelled it"}' }, { status: 401, body: '' }]) {
    reply = bad;
    assert.equal((await talker.post('/v1/voice/listen', { sound: soundOf({ text: 'whatever' }) })).status, 503, bad.body);
  }
  reply = { status: 200, body: 'I will answer this myself' };
  assert.equal((await talker.post('/v1/voice/speak', { say: 'person' })).status, 503);
  const log = JSON.stringify(world.log);
  assert.ok(log.includes('voice.provider.failed'));
  for (const text of ['key-of-the-operator', 'where is my order', 'answer this myself']) assert.equal(log.includes(text), false, text);
});

test('a provider that does not say how sure it is can be used, and nothing it heard is a yes', async (t) => {
  let words = 'cancel order DS-20417';
  const world = await worldOf(t, { server: {
    settings: { speech: { plain: { address: 'https://93.184.215.20/v1', hears: { model: 'ear' }, speaks: { model: 'mouth', voices: { en: 'calm' } } } } },
    transport: async ({ url }) => ({ status: 200, headers: {}, body: url.endsWith('/speech') ? Buffer.from(soundOf({ text: 'x' }), 'base64') : new TextEncoder().encode(JSON.stringify({ text: words, certainty: 1, logprobs: [{ logprob: 0 }] })) }),
  } });
  await turnOn(world, { provider: 'plain', minutesPerDay: 60 });
  const talker = await voiceTalker(world, { token: world.token(SHOP, 'cust-1') });
  assert.equal((await talker.speak({ text: 'x' })).json.status, 'needs_confirmation');
  words = 'yes';
  await talker.speak({ text: 'x' });
  assert.equal(await executed(world), 0);
});

test('a provider where the data of the tenant may not be is refused, when it is chosen and when it is used', async (t) => {
  const provider = { address: 'https://93.184.215.20/v1', hears: { model: 'ear' }, speaks: { model: 'mouth', voices: { en: 'calm' } } };
  const world = await worldOf(t, { server: { settings: { speech: { near: { ...provider, region: 'eu-west' }, far: { ...provider, region: 'us-east' }, unknown: provider } } } });
  const { platform } = world.server.modules.store;
  await turnOn(world, { provider: 'far', minutesPerDay: 60 });
  const { post } = await voiceTalker(world);
  const kept = await platform.tenants.get(platformScope(), scope.tenantId);
  await platform.tenants.put(platformScope(), { ...(kept as { tenant: any }).tenant, residency: { restrict: true, home: 'eu-west', allowed: [] } }, { ifVersion: kept?.version as number });
  assert.equal((await post('/v1/voice/speak', { say: 'working' })).status, 404);
  assert.deepEqual(await inTenant(world, async () => world.server.modules.voice.choices()), ['near', 'offline']);
  for (const name of ['far', 'unknown', 'nobody']) await assert.rejects(turnOn(world, { provider: name, minutesPerDay: 60 }, 1), /no such provider/);
  await turnOn(world, { provider: 'near', minutesPerDay: 60 }, 1);
});

test('the setting takes a provider and minutes and nothing else, over what was seen', async (t) => {
  const world = await worldOf(t);
  for (const value of [{}, { provider: 'offline' }, { provider: 'offline', minutesPerDay: 0 }, { provider: 'offline', minutesPerDay: 1.5 }, { provider: 'offline', minutesPerDay: 100_001 }, { provider: 'offline', minutesPerDay: 5, keyRef: 'env:X' }, null]) {
    await assert.rejects(turnOn(world, value as object), { code: 'validation_failed' }, JSON.stringify(value));
  }
  await turnOn(world);
  await assert.rejects(turnOn(world), { code: 'conflict' });
  assert.deepEqual((await world.ledger(SHOP, 'voice.channel.configured')).map(({ data }) => data), [{ on: true, changeId: 'c', settings: { provider: 'offline', minutesPerDay: 60 } }]);
});
