/** The widget without a browser: what it draws, what it asks the server, and whom it listens to. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createBridge } from '../src/bridge.js';
import { COMPONENT_NAMES, drawCard, type CardTools } from '../src/cards.js';
import { paintOf } from '../src/brand.js';
import { Chat } from '../src/chat.js';
import { Client, RequestFailed } from '../src/client.js';
import { placeOf, textsFor } from '../src/texts.js';
import type { Action, Payload } from '../src/types.js';
import { FakeDocument, FakeElement, asDocument, tick } from './fake-dom.js';

const MARKUP = '<img src=x onerror=alert(1)><script>alert(2)</script>';

function toolsOf(locale = 'en'): { tools: CardTools; pressed: Action[]; said: string[]; document: FakeDocument } {
  const [document, pressed, said]: [FakeDocument, Action[], string[]] = [new FakeDocument(), [], []];
  const tools: CardTools = { document: asDocument(document), locale, texts: textsFor(locale), press: async (action) => (pressed.push(action), true), say: async (text) => (said.push(text), true) };
  return { tools, pressed, said, document };
}
const draw = (tools: CardTools, payload: Partial<Payload>, said?: string): FakeElement => drawCard(tools, { component: 'info_card', version: 1, props: {}, fallbackText: 'in words', ...payload }, said)?.element as unknown as FakeElement;

interface Asked {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly token: string | null;
}
const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(value), { status, headers });
const stream = (...events: [string, unknown][]): Response => new Response(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
const reply = (more: object = {}) => ({ status: 'answered', text: 'Hello.', ui: [], citations: [], ...more });
const failure = (code: string, retryable: boolean) => ({ error: { code, message: `about ${code}`, retryable } });
const OPENED = { sessionId: 's_1', locale: 'en', disclosure: { text: 'This is an AI system.' }, signedIn: false, requiredConsent: [] };

/** A server that gives these answers in turn. */
function serverOf(answers: (Response | Error)[], token: (renew: boolean) => Promise<string | undefined> = async () => undefined): { client: Client; asked: Asked[]; waits: number[] } {
  const [asked, waits]: [Asked[], number[]] = [[], []];
  let keys = 0;
  const client = new Client({
    fetch: async (path, init) => {
      asked.push({ path: String(path), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>, token: new Headers(init?.headers).get('authorization') });
      const answer = answers.shift() ?? new Error('nothing left to answer');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    token, newKey: () => `key-${(keys += 1)}`, wait: async (ms) => void waits.push(ms),
  });
  return { client, asked, waits };
}

async function chatOf(answers: (Response | Error)[], opened: object = OPENED): Promise<{ page: FakeElement; document: FakeDocument; asked: Asked[]; write: (text: string) => Promise<void>; chat: Chat }> {
  const document = new FakeDocument();
  const { client, asked } = serverOf([json(opened), ...answers]);
  const chat = new Chat({ document: asDocument(document), client, onClose: () => undefined });
  await chat.start('en');
  return {
    page: document.body, document, asked, chat,
    async write(text) {
      const [field] = document.body.all('textarea');
      assert.ok(field);
      field.value = text;
      field.dispatch('keydown', { key: 'Enter' });
      await tick();
    },
  };
}

test('every component draws what came as text: markup of a customer, a model or a tenant\'s system stays text', () => {
  for (const component of [...COMPONENT_NAMES, 'made_up']) {
    const { tools } = toolsOf();
    const list = [{ label: MARKUP, merchant: MARKUP, [MARKUP]: MARKUP, amount: 3 }, MARKUP];
    const card = draw(tools, { component, props: { title: MARKUP, question: MARKUP, note: MARKUP, items: list, accounts: list, transactions: list, nested: { deep: [[MARKUP]] } }, fallbackText: MARKUP, actions: [{ id: 'a', label: MARKUP, kind: 'reply' }] });
    assert.ok(card.textContent.includes(MARKUP), component);
    assert.ok(card.all().every(({ tagName }) => !['img', 'script'].includes(tagName)));
  }
});

test('every component the packs name is registered', () => {
  const named = ['confirmation', 'info_card', 'account_balance_summary', 'transactions_list', 'card_control_panel', 'onboarding_progress', 'slot_input', 'slot_select', 'offers_showcase'];
  assert.deepEqual(named.filter((name) => !COMPONENT_NAMES.includes(name)), []);
  assert.ok(COMPONENT_NAMES.length >= 17);
});

test('a card shows its list, the rest of its values, numbers and days in the customer\'s way, and no internal names', () => {
  const { tools } = toolsOf();
  const card = draw(tools, { component: 'bill_payment_options', props: { actionId: 'x.y', billers: [{ biller: 'Demo Water', due: 1340.5, dueOn: '2027-01-05' }], dueNow: true } });
  assert.equal(card.textContent, 'BillsDemo Water1,340.5Due onJan 5, 2027Due nowYes');
  const many = draw(tools, { component: 'transactions_list', props: { transactions: Array.from({ length: 11 }, (_, at) => ({ merchant: `M${at}`, amount: at })) } });
  assert.equal(many.all('li').length, 9);
  assert.match(many.textContent, /\+ 3 more$/);
  const ask = draw(tools, { component: 'transfer_confirmation', props: { actionId: 'pay', title: { en: 'Send money', ar: 'إرسال' }, arguments: { customerId: 'cust-1', amount: 25, to: 'Sam' }, expiresAt: 'x' } });
  assert.equal(ask.textContent, 'Send moneyAmount25ToSam');
});

test('what a card shows whole is not said twice; what it had to shorten is', async () => {
  const orders = (count: number) => Array.from({ length: count }, (_, at) => ({ item: `DS-${at}` }));
  const answer = (count: number) => reply({ text: `Orders\n${count} orders\nAnything else?`, ui: [{ component: 'info_card', version: 1, props: { items: orders(count) }, fallbackText: `Orders\n${count} orders` }] });
  const { page, write } = await chatOf([stream(['done', answer(2)]), stream(['done', answer(30)])]);
  await write('my orders');
  assert.match(page.textContent, /Anything else\?OrdersDS-0DS-1/);
  assert.doesNotMatch(page.textContent, /2 orders/);
  await write('all of them');
  assert.match(page.textContent, /30 orders/);
});

test('an unknown component or version is told in words, once', () => {
  const { tools } = toolsOf();
  assert.equal(draw(tools, { component: 'constructor' }).textContent, 'in words');
  assert.equal(draw(tools, { version: 2 }).textContent, 'in words');
  assert.equal(draw(tools, { component: 'unknown' }, 'this is in words already'), undefined);
});

test('only web addresses become links', () => {
  const { tools } = toolsOf();
  const link = (href: string): Action => ({ id: 'l', label: 'go', kind: 'link', href });
  const card = draw(tools, { props: { site: 'https://shop.example/a', bad: 'javascript:alert(1)' }, actions: [link('javascript:alert(1)'), link('data:text/html,x'), link('https://shop.example/b')] });
  assert.deepEqual(card.all('a').map(({ attributes }) => [attributes.get('href'), attributes.get('rel')]), [['https://shop.example/a', 'noopener noreferrer'], ['https://shop.example/b', 'noopener noreferrer']]);
});

test('a card takes one answer; a typed answer is sent as a message', async () => {
  const { tools, pressed, said } = toolsOf();
  const card = draw(tools, { component: 'slot_input', props: { question: 'Which order?' }, actions: [{ id: 'yes', label: 'Yes', kind: 'confirm', value: { question: 'q' } }, { id: 'no', label: 'No', kind: 'cancel' }] });
  card.button('Yes').click();
  card.button('No').click();
  await tick();
  assert.deepEqual(pressed.map(({ id, value }) => [id, value]), [['yes', { question: 'q' }]]);
  const [field] = card.all('input');
  assert.ok(field);
  field.value = ' DS-1 ';
  card.all('form')[0]?.dispatch('submit');
  assert.deepEqual(said, ['DS-1']);
});

test('a conversation: the disclosure first, a message, a question answered with yes', async () => {
  const card = { component: 'confirmation', version: 1, props: { actionId: 'a', title: 'Cancel order', arguments: { order: 'DS-1' } }, fallbackText: 'Cancel order', actions: [{ id: 'confirm', label: 'Confirm', kind: 'confirm', value: { question: 'q-1' } }] };
  const { page, write, asked } = await chatOf([stream(['status', { stage: 'understanding' }], ['done', reply({ status: 'needs_confirmation', text: MARKUP, ui: [card] })]), json(reply({ text: 'Cancelled.' }))]);
  assert.match(page.textContent, /This is an AI system\./);
  await write('cancel my order');
  assert.ok(page.textContent.includes(MARKUP));
  page.button('Confirm').click();
  await tick();
  assert.match(page.textContent, /Cancelled\./);
  assert.deepEqual(asked.map(({ path }) => path), ['/v1/disclosure', '/v1/chat/stream', '/v1/chat/confirm']);
  assert.deepEqual(asked[1]?.body['input'], { kind: 'text', text: 'cancel my order' });
  assert.deepEqual([asked[2]?.body['question'], asked[2]?.body['accepted'], asked[2]?.body['sessionId']], ['q-1', true, 's_1']);
});

test('the sources of an answer: a page is a link, a document is named, and what is neither leads nowhere', async () => {
  const { page, write } = await chatOf([stream(['done', reply({ text: 'Within 21 days.', citations: [{ title: 'Returns', uri: 'https://www.shop.example/returns' }, { title: MARKUP }, { title: 'Trap', uri: 'javascript:alert(1)' }, { title: ' ' }, { title: 'Terms', place: { kind: 'page', number: 3, to: 4 } }, { title: 'Fees', place: { kind: 'sheet', number: 2, name: MARKUP } }, { title: 'Tour', place: { kind: 'slide', number: 5 } }, { title: 'Odd', place: { kind: MARKUP, number: 1 } }] })])]);
  await write('How long?');
  const [section] = page.all('section').filter(({ className }) => className === 'sources');
  assert.ok(section);
  assert.equal(section.all('li').length, 7);
  assert.deepEqual(section.all('li').slice(3).map(({ textContent }) => textContent), ['Terms, page 3–4', `Fees, sheet ${MARKUP}`, 'Tour, slide 5', 'Odd']);
  assert.deepEqual(section.all('a').map((link) => link.attributes.get('href')), ['https://www.shop.example/returns']);
  assert.ok(section.textContent.includes(MARKUP) && section.textContent.includes('Trap'));
});

test('a source that was read from a picture says so, in both languages', async () => {
  for (const [locale, said] of [['en', 'Fees, page 2 (read from a picture)'], ['ar', 'Fees، صفحة 2 (قُرئ من صورة)']] as const) assert.equal(`Fees${placeOf(textsFor(locale), { kind: 'page', number: 2 })} (${textsFor(locale).pictured})`, said);
  const { page, write } = await chatOf([stream(['done', reply({ text: '30 riyals.', citations: [{ title: 'Fees', pictureCertainty: 97 }, { title: 'Terms' }] })])]);
  await write('How much?');
  assert.deepEqual(page.all('section').find(({ className }) => className === 'sources')?.all('li').map(({ textContent }) => textContent), ['Fees (read from a picture)', 'Terms']);
});

test('a confirmation without buttons of its own is answered with its token', async () => {
  const summary = { component: 'confirmation', version: 1, props: { title: 'Pay' }, fallbackText: 'Pay' };
  const { page, write, asked } = await chatOf([stream(['done', reply({ confirmation: { token: 't-1', summary } })]), json(reply())]);
  await write('pay');
  page.button('Cancel').click();
  await tick();
  assert.deepEqual([asked[2]?.body['token'], asked[2]?.body['accepted']], ['t-1', false]);
});

test('a lost line, a stream cut off and a node that stops are asked again with the same key', async () => {
  const { client, asked } = serverOf([new Error('line lost'), stream(['status', {}]), stream(['error', failure('unavailable', true)]), json(failure('unavailable', true), 503, { 'retry-after': '1' }), stream(['done', reply()])]);
  const answer = await client.chat('s_1', 'en', client.newKey(), { kind: 'text', text: 'hello' }, () => undefined);
  assert.equal(answer.text, 'Hello.');
  assert.equal(asked.length, 5);
  assert.deepEqual(new Set(asked.map(({ body }) => body['idempotencyKey'])), new Set(['key-1']));
});

test('a refusal is not asked again, a limit is told, and trying again by hand keeps the key', async () => {
  const refused = serverOf([json(failure('validation_failed', false), 400)]);
  await assert.rejects(refused.client.open('en'), (error: RequestFailed) => error.failure.code === 'validation_failed');
  assert.equal(refused.asked.length, 1);
  const { page, write, asked } = await chatOf([json(failure('rate_limited', true), 429), stream(['done', reply()])]);
  await write('hello');
  assert.match(page.textContent, /about rate_limited/);
  page.button('Try again').click();
  await tick();
  assert.match(page.textContent, /Hello\./);
  assert.equal(asked[1]?.body['idempotencyKey'], asked[2]?.body['idempotencyKey']);
});

test('an answer that could not be given yet ends with a button that sends the same again', async () => {
  const busy = () => reply({ status: 'failed', text: 'Still being worked on.', error: failure('unavailable', true).error });
  const three = (make: () => Response) => [make(), make(), make()];
  const summary = { component: 'confirmation', version: 1, props: { title: 'Pay' }, fallbackText: 'Pay' };
  const card = { ...summary, actions: [{ id: 'confirm', label: 'Confirm', kind: 'confirm', value: { question: 'q-1' } }] };
  for (const [locale, again, ask, yes] of [['en', 'Try again', reply({ ui: [card] }), 'Confirm'], ['ar', 'حاول مرة أخرى', reply({ confirmation: { token: 't-1', summary } }), 'تأكيد']] as const) {
    const { page, write, asked } = await chatOf([...three(() => stream(['done', busy()])), stream(['done', ask]), ...three(() => json(busy())), json(reply({ text: 'Paid.' }))], { ...OPENED, locale });
    await write('pay');
    assert.match(page.textContent, /Still being worked on/);
    page.button(again).click();
    await tick();
    assert.equal(new Set(asked.slice(1, 5).map(({ body }) => JSON.stringify(body))).size, 1, 'the same message, key and all');
    page.button(yes).click();
    await tick();
    page.button(again).click();
    await tick();
    assert.match(page.textContent, /Paid\./);
    assert.equal(new Set(asked.slice(5, 9).map(({ path, body }) => path + JSON.stringify(body))).size, 1, 'the same yes, key and all');
    assert.equal(asked.length, 9);
  }
});

test('a token that ran out is renewed also where its address may not fail any more', async () => {
  const { client, asked } = serverOf([json(failure('rate_limited', true), 429), json(OPENED)], async (renew) => (renew ? 'new' : 'old'));
  await client.open('en');
  assert.deepEqual(asked.map(({ token }) => token), ['Bearer old', 'Bearer new']);
});

test('a token that ran out is renewed once', async () => {
  const renewals: boolean[] = [];
  const { client, asked } = serverOf([json(failure('unauthenticated', false), 401), json(OPENED), json(failure('unauthenticated', false), 401), json(failure('unauthenticated', false), 401)], async (renew) => (renewals.push(renew), renew ? 'new' : 'old'));
  await client.open('en');
  assert.deepEqual(asked.map(({ token }) => token), ['Bearer old', 'Bearer new']);
  await assert.rejects(client.open('en'), RequestFailed);
  assert.deepEqual(renewals, [false, true, false, true]);
});

test('a session that is over offers a new chat, and Arabic reads from right to left', async () => {
  const { page, write, asked, document, chat } = await chatOf([json(failure('not_found', false), 404), json({ ...OPENED, sessionId: 's_2', locale: 'ar' })]);
  await write('hello');
  page.button('Start a new chat').click();
  await tick();
  assert.equal(asked.at(-1)?.path, '/v1/disclosure');
  assert.deepEqual([document.documentElement.attributes.get('dir'), document.documentElement.attributes.get('lang')], ['rtl', 'ar']);
  assert.ok(page.button('إرسال'));
  chat.focus();
});

test('a consent that is needed is asked for with the server\'s text, and given for the version shown', async () => {
  const item = { purpose: 'service', version: '3', text: 'May we?', granted: false };
  const { page, asked } = await chatOf([json({ items: [item] }), json({ ...item, granted: true })], { ...OPENED, signedIn: true, requiredConsent: ['service'] });
  assert.match(page.textContent, /May we\?/);
  page.button('I agree').click();
  await tick();
  assert.deepEqual(asked.at(-1)?.body, { purpose: 'service', version: '3', granted: true, locale: 'en' });
});

test('the frame hears its parent only, keeps to the first page, and asks it for a token', async () => {
  const listeners: ((event: object) => void)[] = [];
  const posted: [unknown, string][] = [];
  const parent = { postMessage: (message: unknown, to: string) => void posted.push([message, to]) };
  const window = { parent, addEventListener: (_: string, listener: (event: object) => void) => void listeners.push(listener), setTimeout, clearTimeout };
  const started: unknown[] = [];
  const bridge = createBridge({ window: window as unknown as Window, onStart: (start) => void started.push(start), onShown: () => undefined, onHidden: () => undefined });
  const hear = (data: unknown, origin = 'https://shop.example', source: unknown = parent): void => listeners.forEach((listener) => listener({ data, origin, source }));
  hear({ type: 'ameen:start', signsIn: true }, 'https://evil.example', {});
  assert.deepEqual(started, []);
  hear({ type: 'ameen:start', locale: 'ar', signsIn: true });
  hear({ type: 'ameen:start', locale: 'en' }, 'https://evil.example');
  assert.deepEqual(started, [{ locale: 'ar' }]);
  const token = bridge.token(false);
  hear({ type: 'ameen:token', token: 'theirs' }, 'https://evil.example');
  hear({ type: 'ameen:token', token: 'abc' });
  assert.equal(await token, 'abc');
  assert.equal(await bridge.token(false), 'abc');
  hear({ type: 'ameen:start', question: 'Where is my order?' });
  hear({ type: 'ameen:start', question: 'x'.repeat(301) });
  hear({ type: 'ameen:start', question: 7 });
  assert.deepEqual(started.slice(1), [{ locale: undefined, question: 'Where is my order?' }, { locale: undefined }, { locale: undefined }]);
  hear({ type: 'ameen:start', signsIn: false });
  assert.equal(await bridge.token(false), undefined, 'signed out: the token is forgotten');
  assert.deepEqual(posted, [[{ type: 'ameen:ready' }, '*'], [{ type: 'ameen:token' }, 'https://shop.example']]);
});

test('a page may suggest a first question: it stands in the field, is not sent for the customer, and never comes back or covers what they write', async () => {
  const { page, asked, chat } = await chatOf([json({}), json({}), json({})]);
  const before = asked.length;
  await chat.start('en', 'Where is my order?');
  const [field] = page.all('textarea');
  assert.ok(field);
  assert.equal(field.value, 'Where is my order?');
  assert.equal(asked.slice(before).filter(({ path }) => path.includes('messages')).length, 0);
  field.value = 'my own words';
  await chat.start('en', 'Where is my order?');
  assert.equal(field.value, 'my own words');
  field.value = '';
  await chat.start('en', 'Where is my order?');
  assert.equal(field.value, '');
});

test('a question that a page suggests late leaves what somebody began to write', async () => {
  const { page, chat } = await chatOf([json({})]);
  const [field] = page.all('textarea');
  assert.ok(field);
  field.value = 'my own words';
  await chat.start('en', 'Where is my order?');
  assert.equal(field.value, 'my own words');
});

test('the script tag: a button, a frame of the chat host, and a token for that host only', async () => {
  const source = stripTypeScriptTypes(readFileSync(fileURLToPath(new URL('../src/widget.ts', import.meta.url)), 'utf8'), { mode: 'transform' });
  const document = new FakeDocument();
  const tag = new FakeElement('script');
  tag.src = 'https://chat.shop.example/widget.js';
  tag.dataset['question'] = 'Where is my order?';
  document.currentScript = tag;
  const listeners: ((event: object) => void)[] = [];
  const window: Record<string, unknown> = { addEventListener: (_: string, listener: (event: object) => void) => void listeners.push(listener), dispatchEvent: () => true };
  runInNewContext(source, { window, document, HTMLScriptElement: FakeElement, URL, Event });
  const chat = window['ameenChat'] as { open(): void; signIn(token: () => Promise<string>): void; signOut(): void };
  document.body.button('Chat').click();
  const [frame] = document.body.all('iframe');
  assert.ok(frame);
  assert.equal(frame.src, 'https://chat.shop.example/widget');
  assert.equal(frame.attributes.get('allow'), 'microphone https://chat.shop.example', 'the chat host may ask for a microphone, and nobody else in the frame');
  const posted: [Record<string, unknown>, string][] = [];
  frame.contentWindow = { postMessage: (message: Record<string, unknown>, to: string) => void posted.push([message, to]) };
  const hear = (type: string, origin = 'https://chat.shop.example', from: unknown = frame.contentWindow): void => listeners.forEach((listener) => listener({ data: { type }, origin, source: from }));
  chat.signIn(async () => 'abc');
  hear('ameen:token', 'https://evil.example');
  hear('ameen:token', undefined, {});
  hear('ameen:ready');
  hear('ameen:token');
  await tick();
  assert.deepEqual(posted.map(([message, to]) => [message['type'], message['token'], message['signsIn'], to]), [['ameen:start', undefined, true, 'https://chat.shop.example'], ['ameen:shown', undefined, undefined, 'https://chat.shop.example'], ['ameen:token', 'abc', undefined, 'https://chat.shop.example']]);
  assert.equal(posted[0]?.[0]['question'], 'Where is my order?');
  hear('ameen:close');
  assert.equal(frame.styles.get('display'), 'none');
  assert.equal(posted.at(-1)?.[0]['type'], 'ameen:hidden', 'the frame is told, so that its microphone goes off');
});

test('the name a business gave its assistant stands above the chat as text, and its color never makes a text hard to read', async () => {
  const { document, page } = await chatOf([], { ...OPENED, brand: { name: MARKUP, color: '#0b5c8a' } });
  assert.deepEqual([document.title, page.all('h2')[0]?.textContent, page.all('img').length], [MARKUP, MARKUP, 0]);
  assert.equal((await chatOf([])).document.title, textsFor('en').title);
  const light = (color: string): number => [1, 3, 5].map((from) => Number.parseInt(color.slice(from, from + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)).reduce((sum, part, index) => sum + part * ([0.2126, 0.7152, 0.0722][index] as number), 0);
  for (const color of ['#000000', '#ffffff', '#777777', '#767676', '#0b5c8a', '#ffd166', '#ff0000', '#00ff00']) {
    const paint = paintOf(color);
    assert.ok(paint);
    const [a, b] = [light(paint.fill), light(paint.on)].sort((x, y) => y - x) as [number, number];
    assert.ok((a + 0.05) / (b + 0.05) >= 4.5, color);
  }
  for (const wrong of [undefined, 'red', '#fff', '#0b5c8a;}', 'url(x)']) assert.equal(paintOf(wrong), undefined);
});
