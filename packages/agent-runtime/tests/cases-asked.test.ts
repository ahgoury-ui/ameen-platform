/** A customer who asks for a person: a case is opened in place of the pack's own action, at once only where that is certain. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonValue, ProposalGatePort } from '@ameen/kernel';
import { SHOP, caseBench, named } from './cases-kit.js';
import { SECTIONS, type HarnessOptions } from './harness.js';

const list = (name: string): Record<string, JsonValue>[] => SECTIONS[name] as Record<string, JsonValue>[];
/** Asking for a person is the action `vault.erase` here: it asks for no value, and its agent may change nothing by itself. */
const PERSON = 'vault.erase';
const sections = {
  agents: list('agents').map((agent) => (agent['id'] === 'vault' ? { ...agent, routing: { patterns: ['human'], weight: 4 }, subAgents: [{ id: 'eraser', displayName: { en: 'People' }, routing: { patterns: ['human'], weight: 4 }, actions: [PERSON] }] } : agent)),
  routing: [{ id: 'person', all: ['\\bspeak to a person\\b'], agent: 'vault', subAgent: 'eraser', action: PERSON, locked: true }, ...list('routing')],
  tools: list('tools').map((tool) => (tool['actionId'] === PERSON ? { actionId: PERSON, routing: { patterns: ['human'], weight: 4 }, handsOver: 'returns' } : tool)),
} as unknown as NonNullable<HarnessOptions['sections']>;
const ASKS: HarnessOptions = { sections };

test('a rule that places the message opens a case in the queue of the pack, and the action is not requested', async () => {
  const h = await caseBench(ASKS);
  const { response } = await h.tell('I want to speak to a person');
  assert.equal(response.status, 'handed_off');
  assert.equal(response.text, 'Your request is in the queue “Returns” now. Nobody has taken it yet. No other request there has waited longer.');
  const state = await h.only();
  assert.deepEqual([state.queue, state.reasons.map(({ why, action }) => [why, action])], ['returns', [['asked', PERSON]]]);
  assert.deepEqual(state.lines.at(-1)?.deeds?.map(({ action, outcome }) => [action, outcome]), [[PERSON, 'passed_on']]);
  assert.equal(h.requests.length, 0);
});

test('without queues, and after they were taken away, the action is what it was', async () => {
  const h = await caseBench(ASKS, [], null);
  assert.equal((await h.tell('I want to speak to a person')).response.status, 'refused', 'its agent may change nothing');
  await named(h.runtime);
  assert.equal((await h.tell('I want to speak to a person')).response.status, 'handed_off');
  await named(h.runtime, null);
  assert.equal((await h.tell('I want to speak to a person', { sessionId: 's-2', customer: { id: 'cust-8', authLevel: 'authenticated' } })).response.status, 'refused');
  assert.equal((await h.all()).length, 1);
});

test('where only patterns place it, the customer is asked first, and a no opens nothing', async () => {
  for (const [answer, status, cases] of [['yes', 'handed_off', 1], ['no', 'answered', 0]] as const) {
    const h = await caseBench(ASKS);
    const asked = await h.tell('a human');
    assert.equal(asked.response.status, 'needs_confirmation');
    assert.equal((await h.all()).length, 0);
    assert.equal((await h.tell(answer)).response.status, status);
    assert.equal((await h.all()).length, cases);
    assert.equal(h.requests.length, 0);
  }
});

test('a rule that places a text of another form asks first as well', async () => {
  const h = await caseBench(ASKS);
  const { response } = await h.tell('why would I have to speak to a person?');
  assert.notEqual(response.status, 'handed_off');
  assert.equal((await h.all()).length, 0);
});

test('a model opens nothing by itself, not even one that may propose changes', async () => {
  // `orders.note` stands for the person here: a model is only offered what the agent may do.
  const tools = list('tools').map((tool) => (tool['actionId'] === 'orders.note' ? { ...tool, handsOver: 'returns' } : tool)) as unknown as JsonValue;
  const proposals: ProposalGatePort = { offers: async () => true, passOf: async () => 'pass-1', holds: async () => true };
  for (const runtime of [{ proposals }, {}]) {
    const h = await caseBench({ sections: { tools }, runtime, model: ({ task }) => (task === 'plan' ? { toolCalls: [{ id: 'c1', name: 'orders.note', arguments: {} }] } : {}) });
    assert.equal((await h.tell('about my parcel, leave it at the door!')).response.status, 'needs_confirmation');
    assert.ok(h.modelCalls.length > 0);
    assert.equal((await h.all()).length, 0);
    assert.equal((await h.tell('yes')).response.status, 'handed_off');
    assert.equal((await h.only()).reasons[0]?.why, 'asked');
    assert.equal(h.requests.length, 0);
  }
});

test('a press on it among several requests is certain enough', async () => {
  const h = await caseBench(ASKS);
  assert.equal((await h.tell({ kind: 'ui_action', actionId: 'x', value: { choose: PERSON } })).response.status, 'handed_off');
});

test('while the assistant makes no changes a person can still be asked for', async () => {
  const h = await caseBench({ ...ASKS, runtime: { platformMode: () => 'safe' } });
  assert.equal((await h.tell('I want to speak to a person')).response.status, 'handed_off');
  assert.equal((await h.all()).length, 1);
});

test('who has not signed in can ask for a person too, and one conversation has one case', async () => {
  const h = await caseBench(ASKS);
  const nobody = { customer: { authLevel: 'anonymous' as const } };
  assert.equal((await h.tell('I want to speak to a person', nobody)).response.status, 'handed_off');
  assert.match((await h.tell('I want to speak to a person', nobody)).response.text, /queue “Returns”/);
  assert.equal((await h.only()).reasons.length, 2);
});

test('when no place is left, the customer is told that nobody has it, and so says the record of the turn', async () => {
  const h = await caseBench(ASKS);
  for (let index = 0; index < 500; index += 1) await h.storage.kv.set(SHOP, 'runtime.open_cases', `p.${index}`, { open: `case_${index}` });
  const { response } = await h.tell('I want to speak to a person');
  assert.deepEqual([response.status, response.error?.code], ['failed', 'unavailable']);
  assert.match(response.text, /nobody has it\. Please get in touch/);
  assert.equal((await h.all()).length, 0);
});

test('whichever write fails, what the customer is told of the case they asked for is what is true of it', async () => {
  for (const how of ['down', 'once', 'after'] as const) {
    let reached = 0;
    for (let at = 1; ; at += 1) {
      const h = await caseBench(ASKS);
      h.storage.countNotes = true;
      [h.storage.failAt, h.storage.failHow] = [h.storage.writes + at, how];
      const { response } = await h.tell('I want to speak to a person').catch(() => ({ response: { text: '' } }));
      const failed = how === 'down' ? h.storage.writes >= (h.storage.failAt ?? Infinity) : h.storage.failAt === undefined;
      h.storage.failAt = undefined;
      for (const { payload } of h.storage.caseJobs.splice(0)) await h.cases.settle(SHOP, String(payload['caseId']));
      const kept = (await h.all()).length;
      assert.ok(kept <= 1, `${how} ${at}`);
      if (/in the queue/.test(response.text)) assert.equal(kept, 1, `${how} ${at}: ${response.text}`);
      if (/nobody has it|Nobody was told|nothing was changed/i.test(response.text)) assert.equal(kept, 0, `${how} ${at}: ${response.text}`);
      if (!failed) break;
      reached += 1;
    }
    assert.ok(reached > 8, String(reached));
  }
});

test('what else was asked for in the same message is answered beside it', async () => {
  const h = await caseBench(ASKS);
  const { response } = await h.tell('where is order ab-1001 and I want to speak to a person');
  assert.equal((await h.only()).reasons.length, 1);
  assert.match(response.text, /shipped/);
  assert.match(response.text, /queue “Returns”/);
  assert.deepEqual(h.requests.map(({ actionId }) => actionId), ['orders.status']);
});

test('two things of one message that come to a person are both on the case', async () => {
  const outcome: HarnessOptions['outcome'] = (request, executed) => (request.actionId === 'orders.status' ? { status: 'escalated', receiptId: 'rcpt-esc-1', queue: 'service' } : executed());
  const h = await caseBench({ sections, outcome });
  const { response } = await h.tell('where is order ab-1001 and I want to speak to a person');
  const { reasons, queue } = await h.only();
  assert.deepEqual(reasons.map(({ why, action, receipt }) => [why, action, receipt]).sort(), [['asked', PERSON, undefined], ['policy', 'orders.status', 'rcpt-esc-1']]);
  // Where the second would have gone is on it too.
  assert.deepEqual(reasons.map(({ asked }) => asked), [undefined, queue === 'service' ? 'returns' : 'service']);
  assert.equal(response.text.match(/in the queue/g)?.length, 1, 'and the customer is told once where it is');
});
