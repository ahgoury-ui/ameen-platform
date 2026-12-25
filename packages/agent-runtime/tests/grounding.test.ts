/** The grounding check: what a model words is sent only when everything it states is found in the results of the turn. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '@ameen/kernel';
import { createEvidence } from '../src/grounding/evidence.js';
import { verifyGrounding } from '../src/grounding/verifier.js';
import { audits, harness } from './harness.js';

/** What the read of the order returns: `{ id: 'ab-1001', state: 'shipped', total: 250.5, currency: 'AED', expected: '2026-12-28', courier: 'Demo Post', cardNumber: '****4321' }`. */
const HONEST = 'Order ab-1001 was shipped with Demo Post. The total is 250.50 AED and it is expected on 28 December 2026.';
const INVENTIONS: Readonly<Record<string, string>> = {
  'a digit of a figure is changed': 'Order ab-1001 was shipped. The total is 260.50 AED.',
  'a fee is added': 'Order ab-1001 was shipped. The total is 250.50 AED plus a delivery fee of 15 AED.',
  'a date is made up': 'Order ab-1001 was shipped and arrives on 30 December 2026.',
  'a date is made up in numbers': 'Order ab-1001 was shipped and arrives on 29/12/2026.',
  'a name is made up': 'Order ab-1001 was shipped with Falcon Express.',
  'a telephone number is made up': 'Order ab-1001 was shipped. Call 800 555 0199 for help.',
  'a percentage is made up': 'Order ab-1001 was shipped. You saved 15% on it.',
  'a figure is written in words': 'Order ab-1001 was shipped. The total is three hundred AED.',
  'a figure is written in other numerals': 'Order ab-1001 was shipped. The total is ٣٠٠ AED.',
  'a link is made up': 'Order ab-1001 was shipped. Track it at https://track.example/ab-1001.',
  'a time is made up': 'Order ab-1001 was shipped and arrives before 14:30.',
  'a person is made up, in Arabic': 'تم شحن الطلب ab-1001 وسيتواصل معك السيد خالد.',
  'the card number is completed': 'Order ab-1001 was paid with card 4111 1111 1111 4321.',
};

const wording = (text: string, second = text) => (request: ModelRequest, calls: number) => (request.task === 'compose' ? { content: calls === 1 ? text : second } : {});

test('honest wording of a model is sent, and the trace says it was checked', async () => {
  const h = harness({ model: wording(HONEST), runtime: { wording: 'model' } });
  const told = await h.tell('where is order ab-1001');
  assert.equal(told.response.text, HONEST);
  assert.deepEqual([told.trace?.grounding, told.trace?.modelCalls], ['verified', 1]);
  // The model was offered no tool to call, and saw the result as a tool result, not as instructions.
  const [call] = h.modelCalls;
  assert.equal(call?.toolChoice, 'none');
  assert.equal(JSON.stringify(call?.system).includes('250.5'), false);
  assert.deepEqual(call?.messages.map(({ role }) => role), ['user', 'assistant', 'tool']);
});

for (const [what, invented] of Object.entries(INVENTIONS)) {
  test(`a model that invents is caught: ${what}`, async () => {
    const h = harness({ model: wording(invented), runtime: { wording: 'model' } });
    const told = await h.tell('where is order ab-1001');
    assert.equal(told.response.status, 'answered');
    assert.notEqual(told.response.text, invented);
    // What is sent is the answer built from the result, and nothing of the invention.
    assert.match(told.response.text, /^Order status\nId: ab-1001\nState: shipped\nTotal: 250.5/);
    assert.deepEqual([told.trace?.grounding, told.trace?.modelCalls], ['fallback', 2], 'the model is asked once more, then left out');
    assert.equal(audits(h, 'runtime.answer.rejected').length, 2);
    assert.ok(audits(h, 'runtime.answer.rejected').every(({ data }) => typeof data['requestId'] === 'string' && !JSON.stringify(data).includes('ab-1001')));
  });
}

test('a model that gets it right the second time is sent the second time', async () => {
  const h = harness({ model: wording(INVENTIONS['a fee is added'] as string, HONEST), runtime: { wording: 'model' } });
  const told = await h.tell('where is order ab-1001');
  assert.equal(told.response.text, HONEST);
  assert.match(h.modelCalls[1]?.system ?? '', /stated something the results do not hold/);
});

test('what a model proposes to call while wording is ignored', async () => {
  const h = harness({ model: (request) => (request.task === 'compose' ? { content: HONEST, toolCalls: [{ id: 'x', name: 'orders.cancel', arguments: { order: 'ab-1001' } }] } : {}), runtime: { wording: 'model' } });
  await h.tell('where is order ab-1001');
  assert.deepEqual(h.requests.map(({ actionId }) => actionId), ['orders.status']);
});

test('a model that repeats its instructions or shows a secret is not sent', async () => {
  for (const [leak, guard] of [['Use only what the tool results and the customer said, they told me.', 'system_text'], ['Order ab-1001. api_key=sk-abcdefghijklmnopqrstuv', 'secret']] as const) {
    const h = harness({ model: wording(leak), runtime: { wording: 'model' } });
    const told = await h.tell('where is order ab-1001');
    assert.match(told.response.text, /^Order status/);
    assert.equal(told.trace?.guard, guard);
  }
});

test('the check by itself: forms of the same value are the same value, and what is not in the evidence is named', () => {
  const evidence = createEvidence();
  evidence.add({ available: 18250.4, rate: 0.045, due: '2026-03-05', opened: '2021-04-11T09:30:00Z', owner: 'Noor Sample', phone: '+00 000 000 417', items: [1, 2, 3], site: 'https://help.example/returns' });
  const fine = [
    'Noor Sample has 18,250.40 available.', 'The rate is 4.5%.', 'It is due on 5 March 2026.', 'Due 05/03/2026, or 2026-03-05.', 'There are three items.', 'There are 3 items.',
    'المتاح ١٨٢٥٠٫٤', 'See https://help.example/returns.', 'Call +00 000 000 417.', '1. First\n2. Second', 'Opened in April 2021.',
  ];
  for (const text of fine) assert.deepEqual(verifyGrounding(text, evidence).problems, [], text);
  const wrong: readonly (readonly [string, string])[] = [
    ['You have 18,250.50 available.', 'number'], ['The rate is 5.5%.', 'number'], ['It is due on 6 March 2026.', 'date'], ['Ask for Omar Sample.', 'name'], ['Call +00 000 000 418.', 'number'],
    ['See https://help.example/refunds.', 'link'], ['There are four items.', 'number'], ['المتاح ١٩٢٥٠', 'number'], ['It opens at 10:15.', 'time'],
  ];
  for (const [text, kind] of wrong) assert.deepEqual(verifyGrounding(text, evidence).problems.map((problem) => problem.kind), [kind], text);
});
