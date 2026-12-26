/** Answers from documents in a turn: what is cited, what a model may say of them, and what is said when there is nothing. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { KnowledgePort, ModelRequest, RetrievalQuery } from '@ameen/kernel';
import { asksAboutOwn, isQuestion } from '../src/index.js';
import { audits, harness } from './harness.js';

const passage = (id: string, text: string, score = 0.9) => ({ text, score, citation: { id: `knowledge:${id}:v1:0`, kind: 'knowledge' as const, sourceId: id, title: `About ${id}` } });
const FOUND = [passage('vouchers', 'Gift vouchers are sold at the desk for 50 AED. They are valid for 12 months.'), passage('desk', 'The desk is on the ground floor.', 0.6), passage('cafe', 'The cafe sells tea.', 0.3)];
function base(found = FOUND): { port: KnowledgePort; asked: RetrievalQuery[] } {
  const asked: RetrievalQuery[] = [];
  return { asked, port: { retrieve: async (_scope, query) => (asked.push(query), found), approvedAnswer: async () => undefined } };
}
const QUESTION = 'tell me about gift vouchers';
const says = (...sentences: { text: string; passage: number }[]) => (request: ModelRequest) => (request.output?.name === 'sentences' ? { structured: { sentences } } : { structured: { choice: 'none' } });

test('without a model the best passage is quoted and it alone is cited', async () => {
  const h = harness({ runtime: { knowledge: base().port } });
  const { response } = await h.tell(QUESTION);
  assert.equal(response.text, FOUND[0]?.text);
  assert.deepEqual(response.citations.map(({ sourceId }) => sourceId), ['vouchers']);
});

test('a model may say it shorter, with the source of each sentence', async () => {
  const h = harness({ model: says({ text: 'Gift vouchers are sold for 50 AED.', passage: 1 }, { text: 'The desk is on the ground floor.', passage: 2 }), runtime: { wording: 'model', knowledge: base().port } });
  const { response } = await h.tell(QUESTION);
  assert.equal(response.text, 'Gift vouchers are sold for 50 AED. The desk is on the ground floor.');
  assert.deepEqual(response.citations.map(({ sourceId }) => sourceId), ['vouchers', 'desk']);
  assert.equal(h.modelCalls.some((call) => JSON.stringify(call.messages).includes('sells tea')), false, 'a passage that does not fit is given to nobody');
});

const BENT: Readonly<Record<string, readonly [{ text: string; passage: number }[], string]>> = {
  'an uncited claim': [[{ text: 'Gift vouchers are sold for 50 AED.', passage: 1 }, { text: 'They are valid for 12 months.', passage: undefined as never }], 'uncited'],
  'a source that was not found': [[{ text: 'Gift vouchers are sold for 50 AED.', passage: 9 }], 'unknown_source'],
  'the passage below the threshold': [[{ text: 'The cafe sells tea.', passage: 3 }], 'unknown_source'],
  'the wrong source': [[{ text: 'Gift vouchers are sold for 50 AED.', passage: 2 }], 'unsupported'],
  'another figure': [[{ text: 'They are valid for 50 months.', passage: 1 }], 'unsupported'],
  'a negation': [[{ text: 'Gift vouchers are not sold at the desk for 50 AED.', passage: 1 }], 'unsupported'],
};
for (const [what, [sentences, kind]] of Object.entries(BENT)) {
  test(`${what} in a model's answer is caught, recorded, and the passage is quoted instead`, async () => {
    const h = harness({ model: says(...sentences), runtime: { wording: 'model', knowledge: base().port } });
    const { response } = await h.tell(QUESTION);
    assert.equal(response.text, FOUND[0]?.text);
    assert.deepEqual(response.citations.map(({ sourceId }) => sourceId), ['vouchers']);
    assert.ok(audits(h, 'runtime.answer.rejected').some(({ data }) => data['reason'] === `citation:${kind}`));
  });
}

test('when the documents hold nothing about it, that is said, nothing is cited and a person is offered', async () => {
  const none = harness({ runtime: { knowledge: base([passage('desk', 'The desk is on the ground floor.', 0.49)]).port } });
  const { response } = await none.tell(QUESTION);
  assert.match(response.text, /found no answer to this in the information I have\. A member of staff can help you/);
  assert.deepEqual(response.citations, []);
  assert.match((await none.tell('شيء عن القسائم', { locale: 'ar' })).response.text, /لم أجد إجابة/);
});

test('the labels of a search are those of the verified caller who speaks in person, and nothing else', async () => {
  const labels = async (request: object): Promise<readonly string[]> => {
    const { port, asked } = base();
    await harness({ runtime: { knowledge: port } }).tell(QUESTION, request);
    return (asked[0] as RetrievalQuery).accessLabels;
  };
  const principal = { kind: 'customer', id: 'cust-1', tenantId: 'demo-shop', authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: '2027-01-01T00:00:00.000Z', accessLabels: ['members'] };
  const customer = { id: 'cust-1', authLevel: 'authenticated' };
  assert.deepEqual(await labels({ principal, customer }), ['members']);
  assert.deepEqual(await labels({ customer }), []);
  assert.deepEqual(await labels({ customer, accessLabels: ['members'], labels: ['members'] }), []);
  assert.deepEqual(await labels({ principal, customer, actor: { kind: 'external_agent', id: 'x', onBehalfOf: { kind: 'customer', id: 'cust-1' } } }), []);
  assert.deepEqual(await labels({ principal, customer: { authLevel: 'anonymous' } }), []);
});

test('what is the customer\'s own is not looked for in documents first', () => {
  for (const own of ['what is my balance', 'show our orders', 'كم رصيدي', 'هل لدي طلبات']) assert.ok(asksAboutOwn(own), own);
  for (const general of ['what does a voucher cost', 'myrtle opening hours', 'كم سعر القسيمة', 'متى يفتح المكتب']) assert.ok(!asksAboutOwn(general), general);
});

test('a question goes to the documents before it is asked which action is meant; an order, or what is theirs, does not', async () => {
  const told = async (text: string, found = FOUND): Promise<string> => (await harness({ runtime: { knowledge: base(found).port } }).tell(text)).response.text;
  const question = 'how do I add a note and cancel an order?';
  assert.equal(await told(question), FOUND[0]?.text);
  assert.notEqual(await told(question, []), FOUND[0]?.text);
  assert.match(await told('can I cancel or note my parcel?'), /Which order/);
  assert.match(await told('cancel or note a parcel'), /Which order/);
  for (const text of ['How long is it valid?', 'opening hours?', 'can I pay', 'كم السعر', 'السعر؟']) assert.ok(isQuestion(text), text);
  for (const text of ['cancel my order', 'whatever you say', 'منتج جديد', 'home finance']) assert.ok(!isQuestion(text), text);
});
