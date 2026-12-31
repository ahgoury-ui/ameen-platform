/** People who answer, in the widget without a browser: what is shown, once, and when the server is asked again. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chat } from '../src/chat.js';
import { Client } from '../src/client.js';
import { textsFor } from '../src/texts.js';
import type { Handoff } from '../src/types.js';
import { FakeDocument, asDocument, tick, type FakeElement } from './fake-dom.js';

const MARKUP = '<img src=x onerror=alert(1)>';
const OPENED = { sessionId: 's_1', locale: 'en', disclosure: { text: 'This is an AI system.' }, signedIn: true, requiredConsent: [] };
const LEAVE = { id: 'leave_case', label: 'Go on without a person' };
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });
const done = (more: object): Response => new Response(`event: done\ndata: ${JSON.stringify({ status: 'answered', text: 'Hello.', ui: [], citations: [], ...more })}\n\n`);
const said = (id: string, text: string, from: 'person' | 'platform' = 'person') => ({ id, at: '2026-12-31T10:00:00.000Z', from, name: 'Customer service', text });
const view = (state: Handoff['state'], messages: Handoff['messages'] = [], more: Partial<Handoff> = {}): Handoff => ({ state, messages, ...(state === 'none' ? {} : { queue: 'Customer service', leave: LEAVE, askAgainMs: state === 'taken' ? 4000 : 15_000 }), ...more });
const failure = (code: string, retryable: boolean) => ({ error: { code, message: `about ${code}`, retryable } });

type Answer = Response | Promise<Response>;
interface World {
  readonly page: FakeElement;
  readonly chat: Chat;
  readonly asked: { path: string; body: Record<string, unknown> }[];
  /** What is planned, and not taken back. */
  readonly planned: { ms: number; work: () => void }[];
  readonly answers: Answer[];
  write(text: string): Promise<void>;
  /** The time that was planned has come. */
  pass(): Promise<number>;
  lines(className: string): string[];
  readonly banner: string;
}

async function open(answers: Answer[], opened: object = OPENED): Promise<World> {
  const document = new FakeDocument();
  const asked: World['asked'] = [];
  const planned: World['planned'] = [];
  answers.unshift(json(opened));
  let keys = 0;
  const client = new Client({
    fetch: async (path, init) => {
      asked.push({ path: String(path), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      const answer = answers.shift();
      if (!answer) throw new Error('nothing left to answer');
      return answer;
    },
    token: async () => undefined, newKey: () => `key-${(keys += 1)}`, wait: async () => undefined,
  });
  const chat = new Chat({ document: asDocument(document), client, onClose: () => undefined, later: (ms, work) => {
    const plan = { ms, work };
    planned.push(plan);
    return () => void (planned.includes(plan) && planned.splice(planned.indexOf(plan), 1));
  } });
  await chat.start('en');
  await tick();
  const page = document.body;
  return {
    page, chat, asked, planned, answers,
    async write(text) {
      const [field] = page.all('textarea');
      assert.ok(field);
      field.value = text;
      field.dispatch('keydown', { key: 'Enter' });
      await tick();
    },
    async pass() {
      const plan = planned.shift();
      assert.ok(plan, 'nothing is planned');
      assert.equal(planned.length, 0, 'one question at a time');
      plan.work();
      await tick();
      return plan.ms;
    },
    lines: (className) => page.all('article').filter((one) => one.className.split(' ').includes(className)).map(({ textContent }) => textContent),
    get banner() {
      const [found] = page.all('section').filter(({ className }) => className === 'people');
      return found?.attributes.get('data-state') === 'none' ? '' : (found?.textContent ?? 'not there');
    },
  };
}

test('a request for a person: where it stands, who takes it, what they write, each once and as text', async () => {
  const w = await open([done({ status: 'handed_off', text: 'It is in the queue.', handoff: view('waiting') })]);
  assert.equal(w.banner, '');
  await w.write('a person please');
  assert.equal(w.banner, `Waiting for a person: Customer service${LEAVE.label}`);
  w.answers.push(json(view('taken', [said('c.1', 'A person has your request now.', 'platform'), said('c.2', `Hello ${MARKUP}\nHow can I help?`)])));
  assert.equal(await w.pass(), 15_000);
  assert.deepEqual(w.asked.at(-1), { path: '/v1/chat/messages', body: { sessionId: 's_1', locale: 'en' } });
  assert.deepEqual(w.lines('platform'), ['A person has your request now.']);
  assert.deepEqual(w.lines('person'), [`Customer service · a personHello ${MARKUP}How can I help?`]);
  assert.equal(w.banner, `A person answers you: Customer service${LEAVE.label}`);
  // The same comes again, with one more behind it.
  w.answers.push(json(view('taken', [said('c.2', 'Hello'), said('c.3', 'Are you there?')])));
  assert.equal(await w.pass(), 4000);
  assert.equal(w.asked.at(-1)?.body['after'], 'c.2', 'what arrived here is told by the next question');
  assert.equal(w.lines('person').length, 2);
});

test('a message that is here already is named as well when it is the last that came, or it comes for ever', async () => {
  const w = await open([done({ handoff: view('taken', [said('d.1', 'Which door?')]) })]);
  await w.write('hello');
  // An older one that waited for a sign-in comes first, and then it is all that comes.
  w.answers.push(json(view('taken', [said('c.4', 'Your balance is 12.'), said('d.1', 'Which door?')])), json(view('taken', [said('c.4', 'Your balance is 12.')])), json(view('taken')));
  await w.pass();
  assert.equal(w.asked.at(-1)?.body['after'], 'd.1');
  await w.pass();
  assert.equal(w.asked.at(-1)?.body['after'], 'd.1');
  await w.pass();
  assert.equal(w.asked.at(-1)?.body['after'], 'c.4');
  assert.equal(w.lines('person').length, 2, 'each is shown once');
});

test('while a person answers the assistant says nothing, not even an empty line, and what they wrote stands before an answer', async () => {
  const w = await open([done({ status: 'with_person', text: '', handoff: view('taken', [said('c.1', 'One moment.')]) }), done({ text: 'I am back.', handoff: view('none', [said('c.2', 'It was given back.', 'platform')]) })]);
  await w.write('hello?');
  assert.deepEqual(w.page.all('article').map(({ textContent }) => textContent), ['hello?', 'Customer service · a personOne moment.']);
  await w.write('and now?');
  assert.deepEqual(w.page.all('article').slice(-2).map(({ textContent }) => textContent), ['It was given back.', 'I am back.']);
  assert.equal(w.banner, '');
  assert.equal(w.planned.length, 0, 'nothing is waited for any more');
});

test('the way out is a button that sends what the server gave it, and is locked while something is on its way', async () => {
  let answer: (response: Response) => void = () => undefined;
  const w = await open([done({ status: 'handed_off', handoff: view('waiting') }), new Promise<Response>((resolve) => (answer = resolve))]);
  await w.write('a person please');
  const button = w.page.button(LEAVE.label);
  button.click();
  await tick();
  assert.equal(button.disabled, true);
  assert.deepEqual(w.asked.at(-1)?.body['input'], { kind: 'ui_action', actionId: 'leave_case' });
  answer(done({ text: 'Your request was taken back.', handoff: view('none') }));
  await tick();
  assert.equal(w.banner, '');
  assert.equal(w.page.all('section').find(({ className }) => className === 'people')?.all('button').length, 0);
  assert.equal(w.page.all('textarea')[0]?.focused, 1, 'the keyboard goes back to the field');
  assert.equal(w.planned.length, 0);
});

test('an answer to an older question changes nothing after a newer one', async () => {
  let late: (response: Response) => void = () => undefined;
  const w = await open([done({ handoff: view('waiting') }), new Promise<Response>((resolve) => (late = resolve)), done({ text: 'Taken back.', handoff: view('none') })]);
  await w.write('a person please');
  await w.pass();
  await w.write('never mind');
  late(json(view('taken', [said('c.1', 'Hello')])));
  await tick();
  assert.equal(w.banner, '');
  assert.deepEqual([w.lines('person'), w.planned.length], [[], 0]);
});

test('a question that fails after a newer answer came is not asked again for it', async () => {
  let late: (response: Response) => void = () => undefined;
  const w = await open([done({ handoff: view('waiting') }), new Promise<Response>((resolve) => (late = resolve)), done({ handoff: view('none') })]);
  await w.write('a person please');
  await w.pass();
  await w.write('never mind');
  late(json(failure('unavailable', true), 503));
  await tick();
  assert.equal(w.planned.length, 0);
});

test('a question without an answer is asked again, more and more slowly; one that is refused is not', async () => {
  const w = await open([done({ handoff: view('taken') })]);
  await w.write('a person please');
  const pauses = [];
  for (let time = 0; time < 6; time += 1) pauses.push(await w.pass());
  assert.deepEqual(pauses, [4000, 8000, 16_000, 32_000, 60_000, 60_000]);
  assert.match(w.banner, /A person answers you/, 'what was known stays');
  w.answers.push(json(view('taken')));
  await w.pass();
  w.answers.push(json(failure('not_found', false), 404));
  assert.equal(await w.pass(), 4000, 'once it answers, at the time it says');
  assert.equal(w.planned.length, 0);
});

test('an answer that failed takes nothing away of what is known', async () => {
  const failed = () => done({ status: 'failed', text: 'Not now.', error: failure('unavailable', false).error });
  const w = await open([done({ handoff: view('waiting') }), failed()]);
  await w.write('a person please');
  await w.write('hello?');
  assert.match(w.banner, /Waiting for a person/);
  assert.equal(w.planned.length, 1);
});

test('whoever is signed in finds an earlier request again, where people answer, and nobody else asks for one', async () => {
  const again = await open([json(view('taken', [said('c.7', 'Here is your answer.')]))], { ...OPENED, people: true });
  assert.deepEqual(again.lines('person'), ['Customer service · a personHere is your answer.']);
  for (const opened of [OPENED, { ...OPENED, people: true, signedIn: false }]) assert.deepEqual((await open([], opened)).asked.map(({ path }) => path), ['/v1/disclosure']);
});

test('somebody else who signs in sees nothing of it, and an answer that still comes for the first is dropped', async () => {
  let late: (response: Response) => void = () => undefined;
  const w = await open([done({ handoff: view('taken', [said('c.1', 'For you only.')]) }), new Promise<Response>((resolve) => (late = resolve))]);
  await w.write('a person please');
  await w.pass();
  let opened: (response: Response) => void = () => undefined;
  w.answers.push(new Promise<Response>((resolve) => (opened = resolve)));
  const starting = w.chat.start('en');
  assert.equal(w.banner, '', 'at once, and not only when the new conversation is open');
  opened(json({ ...OPENED, sessionId: 's_2' }));
  await starting;
  late(json(view('taken', [said('c.2', 'For you only, too.')])));
  await tick();
  assert.equal(w.banner, '');
  assert.deepEqual([w.lines('person'), w.planned.length], [[], 0]);
});

test('a new conversation of the same person shows again what was said, and asks from the beginning', async () => {
  const w = await open([json(view('taken', [said('c.1', 'Hello')]))], { ...OPENED, people: true });
  w.answers.push(json({ ...OPENED, people: true }), json(view('taken', [said('c.1', 'Hello')])));
  await w.chat.start('en');
  await tick();
  assert.deepEqual(w.lines('person'), ['Customer service · a personHello']);
  assert.equal(w.asked.at(-1)?.body['after'], undefined);
});

test('what waits for a sign-in is said, also when the request has ended', async () => {
  const w = await open([done({ handoff: { state: 'none', messages: [], signIn: 'Sign in to read it.' } })]);
  await w.write('hello');
  assert.equal(w.banner, 'Sign in to read it.');
});

test('it has words in both languages, and Arabic ones are used in an Arabic conversation', async () => {
  const [en, ar] = [textsFor('en'), textsFor('ar')];
  for (const name of ['waits', 'taken', 'person', 'notice'] as const) assert.ok(ar[name] !== '' && ar[name] !== en[name], name);
  const w = await open([done({ handoff: view('taken', [said('c.1', 'أهلًا')], { queue: 'خدمة العملاء' }) })], { ...OPENED, locale: 'ar' });
  await w.write('موظف');
  assert.match(w.banner, /^يرد عليك موظف: خدمة العملاء/);
});

test('an answer whose server did not know where the request stands changes nothing here, and it is asked again', async () => {
  const unknown = { state: 'unknown', messages: [], askAgainMs: 15_000 } as const;
  const w = await open([done({ handoff: view('taken', [said('c.1', 'One moment.')]) }), done({ status: 'with_person', text: '', handoff: unknown })]);
  await w.write('a person please');
  const before = w.banner;
  assert.match(before, /^A person answers you/);
  await w.write('hello?');
  assert.equal(w.banner, before);
  w.answers.push(json(view('taken', [said('c.2', 'Here I am.')])));
  assert.equal(await w.pass(), 15_000);
  assert.deepEqual([w.asked.at(-1)?.body['after'], w.lines('person').length], ['c.1', 2]);
  // Where nothing was known before, one question settles it.
  const fresh = await open([done({ handoff: unknown }), json(view('none'))]);
  await fresh.write('hello');
  assert.equal(fresh.banner, '');
  await fresh.pass();
  assert.deepEqual([fresh.banner, fresh.planned.length], ['', 0]);
});
