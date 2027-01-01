/** What a tenant agreed on is used up: a person who is asked for and what is urgent still go to people, without a model, and nothing else of the message is done. Decision 0127. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { caseBench, type CaseBench } from './cases-kit.js';
import { SECTIONS, audits, harness, type HarnessOptions } from './harness.js';

const list = (name: string): Record<string, JsonValue>[] => SECTIONS[name] as Record<string, JsonValue>[];
const PERSON = 'vault.erase';
/** A rule of another thing stands before that for a person, and one marks what is urgent. */
const sections = {
  routing: [...list('routing'), { id: 'person', all: ['\\b(speak|talk) to a person\\b'], agent: 'vault', subAgent: 'eraser', action: PERSON }, { id: 'taken', all: ['\\border\\b', '\\b(taken away|stolen)\\b'], agent: 'orders', subAgent: 'changes', action: 'orders.cancel', urgent: true }],
  agents: list('agents').map((agent) => (agent['id'] === 'vault' ? { ...agent, ceiling: 'L3' } : agent)),
  tools: list('tools').map((tool) => (tool['actionId'] === PERSON ? { actionId: PERSON, handsOver: 'returns' } : tool)),
} as unknown as NonNullable<HarnessOptions['sections']>;
/** A model that answers whatever it is asked: the tests look at whether anybody asked it. */
const model: NonNullable<HarnessOptions['model']> = () => ({ content: '{}' });
const passed = (h: CaseBench | ReturnType<typeof harness>): unknown[] => audits(h as ReturnType<typeof harness>, 'runtime.limit.passed').map(({ data }) => [(data as JsonObject)['measure'], (data as JsonObject)['for']]);
function usedUp(measure = 'turns') {
  const over: { measure: string | undefined } = { measure };
  const options: HarnessOptions = { sections, model, runtime: { allowance: async () => (over.measure === undefined ? undefined : { measure: over.measure }) } };
  return { over, options };
}

test('whoever asks for a person is handed over, whatever else the message says, and nothing of the rest is done', async () => {
  for (const [text, why] of [['I want to speak to a person', 'person'], ['where is order ab-1001 and I want to talk to a person', 'person'], ['cancel my order ab-1001, I want to speak to a person', 'person'], ['my order was taken away', 'urgent'], ['there is a fire, and when are you open', 'urgent'], ['سرقوا حقيبتي', 'urgent'], ['ضاعت بطاقتي', 'urgent'], ['I lost my bag', 'urgent']] as const) {
    const { options } = usedUp();
    const h = await caseBench(options);
    const { response } = await h.tell(text);
    assert.equal(response.status, 'handed_off', text);
    assert.match(response.text, /Returns/, text);
    const { reasons } = await h.only();
    assert.deepEqual(reasons.map(({ action }) => action), [PERSON], text);
    assert.deepEqual([h.requests.length, h.modelCalls.length], [0, 0], text);
    assert.deepEqual([passed(h), audits(h, 'runtime.limit.refused').length], [[['turns', why]], 0], text);
    assert.equal((audits(h, 'runtime.turn.completed')[0]?.data as JsonObject)['status'], 'handed_off', `${text}: it is counted`);
  }
});

test('anything else is turned away, and told how a person is asked for; a complaint, a no to a person and a denied word of danger are not urgent', async () => {
  for (const text of ['when are you open', 'this is terrible', "I don't want to talk to a person", 'not urgent at all: where is my order', 'what does the word urgent mean']) {
    const { options } = usedUp('conversations');
    const h = await caseBench(options);
    const { response } = await h.tell(text);
    assert.deepEqual([response.error?.code, (await h.all()).length, h.requests.length, h.modelCalls.length, passed(h)], ['budget_exhausted', 0, 0, 0, []], text);
    assert.match(response.text, /cannot take new requests.*I want to talk to a person/);
  }
  assert.equal((await harness({ runtime: { allowance: async () => ({ measure: 'turns' }) } }).tell('there is a fire')).response.error?.code, 'budget_exhausted', 'without a desk and without an action for it there is nobody here to tell');
});

test('where the tenant has no desk, the answer is what it is without a plan, and what an urgent request needs can be given', async () => {
  for (const text of ['I want to speak to a person', 'my order ab-1001 was taken away']) {
    const { options, over } = usedUp();
    const h = harness(options);
    const limited = (await h.tell(text)).response;
    over.measure = undefined;
    const open = (await harness(options).tell(text)).response;
    assert.deepEqual([limited.status, limited.text, h.modelCalls.length], [open.status, open.text, 0], text);
  }
  const { options } = usedUp();
  const h = harness(options);
  assert.equal((await h.tell('my order was taken away')).response.status, 'needs_confirmation', 'whether the order is to be cancelled');
  assert.equal((await h.tell('yes')).response.status, 'needs_input');
  assert.equal((await h.tell('ab-1001')).response.status, 'needs_confirmation');
  assert.equal((await h.tell('yes')).response.status, 'answered');
  assert.equal(h.executed.get('orders.cancel'), 1);
  // Another rule places the message; that it is urgent leads to a change only after a question whether that is wanted.
  const { response } = await harness(options).tell('cancel my order ab-1001, it was stolen');
  assert.deepEqual([response.status, response.text.includes('ab-1001')], ['needs_confirmation', false]);
});

test('a write that waits for a yes is given up for a person, as always', async () => {
  const { options, over } = usedUp();
  over.measure = undefined;
  const h = await caseBench(options);
  assert.equal((await h.tell('order note: leave it at the door')).response.status, 'needs_confirmation');
  over.measure = 'turns';
  assert.equal((await h.tell('I want to speak to a person')).response.status, 'handed_off');
  assert.equal(h.executed.get('orders.note'), undefined);
  assert.deepEqual(passed(h), [['turns', 'person']], 'the limit is asked about once in a message');
});

test('a server that stops on the way: another one hands over, once', async () => {
  let taken = 0;
  for (let write = 1; write <= 16; write += 1) {
    const { options, over } = usedUp();
    const h = await caseBench(options);
    h.storage.failAt = h.storage.writes + write;
    await h.tell('I want to speak to a person', { idempotencyKey: 'm-1' });
    h.storage.failAt = undefined;
    h.clock.advance(120_001);
    over.measure = taken % 2 === 0 ? undefined : 'turns';
    const { response, trace } = await h.tell('I want to speak to a person', { idempotencyKey: 'm-1' }, h.node({ nodeId: 'node-2' }));
    if ((trace?.resumed ?? 0) === 0) continue;
    taken += 1;
    assert.notEqual(response.error?.code, 'budget_exhausted', `stopped at write ${write}`);
    assert.equal((await h.all()).length, 1, `stopped at write ${write}`);
  }
  assert.ok(taken > 2);
});
