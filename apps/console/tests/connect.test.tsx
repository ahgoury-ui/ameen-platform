/** @jsxRuntime automatic */
/** The wizard that connects a system: what a press changes, and every step in both languages, with the words of a hostile document in it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, type Language } from '../src/App.js';
import { STEPS, argumentsOf, changed, connectionWith, contentOf, inOrder, linesOf, questionsOf, stepToStart, withText, wordFor, type Choice, type Content, type Draft, type Looked, type Operation, type PackView } from '../src/connect.js';
import type { Json, WizardBlock } from '../src/definition.js';
import { connectScreens } from '../src/screens/connect.js';
import { BlockBody } from '../src/ui/BlockView.js';
import { DraftView } from '../src/ui/connect/DraftView.js';
import { requestFor } from '../src/ui/connect/work.js';
import { show, tagsOf, unreadable } from './helpers.js';

const EVIL = '<img src=x onerror=alert(1)>"\'';
const BLOCK = connectScreens[0]?.blocks[0] as WizardBlock;
const field = (pointer: string, more: object = {}) => ({ pointer, name: pointer.split('/').at(-1) ?? '', type: 'string', required: true, description: EVIL, ...more });
const OPERATIONS: readonly Operation[] = [
  { name: 'listOrders', access: 'read', notes: ['deprecated', 'a_code_of_tomorrow'], title: EVIL, description: EVIL, inputs: [field('/query/customerId'), field('/query/page', { type: 'integer', required: false })], outputs: [field('/orders/*/phone', { type: 'phone-kind', description: `of the courier ${EVIL}` })], leftOut: [{ pointer: '/query/x', reason: 'choice', required: false }], rest: { method: 'GET', path: '/orders' } },
  { name: 'cancelOrder', access: 'write', notes: [], title: 'Cancel', description: '', inputs: [field('/body/orderId'), field('/body/channel')], outputs: [], leftOut: [], rest: { method: 'POST', path: '/orders/cancel' } },
  { name: 'aboutUs', access: 'read', notes: [], title: 'About', description: '', inputs: [], outputs: [], leftOut: [] },
];
const choice = (more: Partial<Choice>): Choice => ({ use: true, reviewed: true, action: 'x', titles: { en: 'X' }, access: 'read', risk: 'low', open: false, agent: 'a', subAgent: 'b', phrases: ['my orders'], inputs: {}, results: {}, ...more });
const CHOICES: Content['choices'] = {
  listOrders: choice({ inputs: { '/query/customerId': { use: 'customer', name: 'customerId', prompts: {} }, '/query/page': { use: 'ask', name: 'page', prompts: { en: 'Which page?', ar: 'أي صفحة؟' } } }, results: { '/orders/*/id': { use: 'show', personal: false, name: 'order' }, '/orders/*/phone': { use: 'mask', personal: true, name: EVIL }, '/total': { use: 'leave_out', personal: false, name: 'total' } } }),
  cancelOrder: choice({ access: 'write', risk: 'high', reviewed: false, inputs: { '/body/orderId': { use: 'ask', name: 'orderId', prompts: { en: 'Which order?' } }, '/body/channel': { use: 'fixed', name: 'channel', prompts: {}, value: 'chat' } } }),
  aboutUs: choice({ use: false }),
};
const DRAFT: Draft = {
  id: 'drf_1', title: EVIL, pack: 'generic', brand: { name: EVIL, color: '#0b5c8a' }, notices: { en: 'We keep this.' }, choices: CHOICES, updatedBy: 'alice', updatedAt: '2026-01-02T03:04:05.000Z',
  connection: { id: 'orders', kind: 'rest', displayName: 'Orders', region: 'local', location: 'https://orders.example', credentialRef: 'env:ORDERS_KEY', auth: { scheme: 'header', header: 'x-key' } },
  source: { kind: 'openapi', title: EVIL, at: '2026-01-02T03:04:05.000Z', servers: [EVIL], operations: OPERATIONS, skipped: [{ name: EVIL, reason: 'own_server' }] },
};
const looked = (more: Partial<Looked> = {}, draft: Partial<Draft> = {}): Looked => ({ draft: { ...DRAFT, ...draft }, version: 3, problems: [{ code: 'not_reviewed', operation: 'cancelOrder' }, { code: 'phrase_unusable', operation: 'listOrders', field: EVIL }, { code: 'brand_unusable' }], connectionApproved: false, ...more });
const PACK: PackView = { id: 'generic', name: { en: 'Shop' }, locales: ['en', 'ar'], defaultLocale: 'en', notices: [{ locale: 'en', text: 'This is an assistant.' }], agents: [{ id: 'a', name: { en: 'A' }, changes: true, subAgents: [{ id: 'b', name: { en: 'B' } }] }] };

test('whoever changes what an operation does has to look at it again, and nothing else is touched', () => {
  const content = contentOf(DRAFT);
  const risky = changed(content, 'listOrders', { risk: 'medium' });
  assert.deepEqual([risky.choices['listOrders']?.reviewed, risky.choices['cancelOrder']], [false, CHOICES['cancelOrder']]);
  assert.equal(changed(content, 'listOrders', { use: false }).choices['listOrders']?.reviewed, true);
  assert.equal(changed(risky, 'listOrders', { reviewed: true }).choices['listOrders']?.reviewed, true);
  assert.equal(changed(content, 'not-there', { use: true }), content);
  assert.deepEqual(Object.keys(contentOf(DRAFT)).sort(), ['brand', 'choices', 'connection', 'notices', 'pack', 'title'], 'what the server found is not sent back');
});

test('the preview follows from what is chosen, without asking anybody', () => {
  const [list, cancel] = [OPERATIONS[0] as Operation, OPERATIONS[1] as Operation];
  assert.deepEqual(linesOf(CHOICES['listOrders'] as Choice), [{ name: 'order', from: '/orders/*/id', masked: false, list: true }, { name: EVIL, from: '/orders/*/phone', masked: true, list: true }]);
  assert.deepEqual(questionsOf(cancel, CHOICES['cancelOrder'] as Choice, 'en'), [{ name: 'orderId', prompt: 'Which order?' }], 'neither what is fixed nor who the customer is');
  assert.deepEqual(argumentsOf(list, CHOICES['listOrders'] as Choice, { page: ' 2 ', customerId: 'cust-2' }), { page: 2 });
  assert.deepEqual(argumentsOf(list, CHOICES['listOrders'] as Choice, { page: '' }), {});
  assert.deepEqual(inOrder(OPERATIONS, CHOICES).map(({ name }) => name), ['cancelOrder', 'listOrders', 'aboutUs']);
});

test('somebody goes on where something is open, and an empty field is one that is not there', () => {
  assert.equal(stepToStart(looked({ problems: [] }, { connection: null, source: null, brand: null, notices: {} })), 'assistant');
  assert.equal(stepToStart(looked({ problems: [] }, { source: null })), 'connection');
  assert.equal(stepToStart(looked({ problems: [{ code: 'not_reviewed', operation: 'x' }] })), 'operations');
  assert.equal(stepToStart(looked({ problems: [{ code: 'connection_refused' }, { code: 'not_reviewed' }] })), 'connection');
  assert.equal(stepToStart(looked({ problems: [] })), 'trial');
  assert.deepEqual(connectionWith(null, { kind: 'mcp' }), { id: '', kind: 'mcp', displayName: '', region: 'local', location: '' });
  assert.equal('auth' in connectionWith(DRAFT.connection, { credentialRef: ' ' }), false, 'without a credential there is nothing to send');
  assert.deepEqual(withText({ en: 'a', ar: 'b' }, 'ar', ''), { en: 'a' });
});

test('a request of the wizard names the version that was seen', () => {
  assert.deepEqual(requestFor(BLOCK, 'submit', { id: 'drf_1', version: 3 }, { reason: 'x' }), { action: BLOCK.actions.find(({ id }) => id === 'submit'), path: '/connect/drafts/drf_1/changes', input: { version: 3, reason: 'x' } });
  assert.deepEqual(requestFor(BLOCK, 'preview', { id: 'a/../b', version: 3 }, {}).path, '/connect/drafts/a%2F..%2Fb/preview');
});

for (const language of Object.keys(LANGUAGES) as Language[]) {
  const { texts } = LANGUAGES[language];
  const readable = (html: string, what: string): void => {
    assert.deepEqual(unreadable(html), [], what);
    assert.equal(tagsOf(html, 'img').length, 0, 'what a document says is text');
    assert.doesNotMatch(html, /undefined|\[object Object\]|NaN|>[a-z]\.[A-Za-z_]+</, what);
  };
  test(`the drafts and every step of one, ${language}`, () => {
    const answer = { items: [{ id: 'drf_1', title: EVIL, pack: 'generic', updatedBy: 'alice', updatedAt: '2026-01-02T03:04:05.000Z' }], packs: [PACK] } as unknown as Json;
    const nothing = (): void => undefined;
    for (const given of [answer, { items: [], packs: [] } as Json]) readable(show(<BlockBody block={BLOCK} loaded={{ at: 'ready', answer: given }} asked={{ typed: {} }} onAsk={nothing} onChoose={nothing} />, language), 'the list');
    const states: Looked[] = [looked(), looked({ problems: [], connectionApproved: true }), looked({}, { connection: { ...(DRAFT.connection as object), kind: 'mcp' } as Draft['connection'] }), looked({}, { brand: null, notices: {}, connection: null, source: null, choices: {} })];
    for (const step of STEPS) for (const [index, start] of states.entries()) {
      const html = show(<DraftView block={BLOCK} start={start} packs={[PACK]} step={step} onClose={nothing} />, language);
      readable(html, `${step} ${index}`);
      assert.ok(html.includes(texts['c.notLive']) && html.includes('aria-current="step"'), step);
    }
    const all = show(<DraftView block={BLOCK} start={looked()} packs={[PACK]} step="operations" onClose={nothing} />, language);
    for (const text of ['c.documentSays', 'c.alwaysConfirmed', 'c.customerSees', 'c.reviewed', 'p.not_reviewed', 'n.deprecated', 'c.namesOnly', 'c.notDescribed'] as const) assert.ok(all.includes(texts[text]), text);
    assert.ok(all.includes('phone-kind') && all.includes('of the courier &lt;img'), 'what the document says of a field of the answer stands beside it');
    assert.ok(all.includes('a_code_of_tomorrow'), 'a note without a word is shown as it is');
    assert.ok(show(<DraftView block={BLOCK} start={looked()} packs={[PACK]} step="trial" onClose={nothing} />, language).includes(texts['c.sandbox']));
    assert.equal(show(<DraftView block={BLOCK} start={looked()} packs={[PACK]} step="approval" onClose={nothing} />, language).includes(`>${texts['c.submit']}</button>`), false, 'nothing is asked for while something is open');
  });

  test(`whoever may only look gets no button that changes something, ${language}`, () => {
    const reading: WizardBlock = { ...BLOCK, actions: BLOCK.actions.filter(({ id }) => id === 'open') };
    for (const step of STEPS) {
      const html = show(<DraftView block={reading} start={looked({ problems: [] })} packs={[PACK]} step={step} onClose={() => undefined} />, language);
      readable(html, step);
      for (const text of ['c.submit', 'c.read', 'c.askConnection', 'c.lookSample'] as const) assert.equal(html.includes(`>${texts[text]}</button>`), false, `${step} ${text}`);
      for (const [fields] of html.matchAll(/<fieldset[^>]*>/g)) assert.match(fields, /disabled/);
    }
  });
}

test('a code has a word, or is shown as it is', () => {
  assert.equal(wordFor(LANGUAGES.en.texts, 'p', 'no_operation'), LANGUAGES.en.texts['p.no_operation']);
  assert.equal(wordFor(LANGUAGES.en.texts, 'p', 'constructor'), 'constructor');
});
