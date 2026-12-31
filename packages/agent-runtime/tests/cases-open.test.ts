/** What opens a case, what goes into it, and what the customer is told: only what is true when it is said. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { DAY, ESCALATES, HOUR, QUEUES, SHOP, caseBench, named, type CaseBench } from './cases-kit.js';
import { audits, pressOn, type Harness, type HarnessOptions } from './harness.js';
import { staff } from './runs-kit.js';

const NOTE = 'order note: leave it at the door';
/** Asks for a note and says yes to it: the gateway sends that to a person. */
const escalate = async (h: Pick<Harness, 'tell'>, changes = {}) => {
  const asked = await h.tell(NOTE, changes);
  return asked.response.status === 'needs_confirmation' ? h.tell('yes', changes) : asked;
};
const HANDOFF = { id: 'to-person', title: { en: 'Pause an order' }, start: 'person', steps: [{ id: 'person', kind: 'handoff', queue: 'returns', text: { en: 'A colleague will help.', ar: 'سيساعدك أحد الزملاء.' } }] };

test('without queues nothing is kept, and the customer is told that nobody was', async () => {
  for (const [locale, words] of [['en', /was not carried out: Add a note\. Nobody was told of it by this message\. Please get in touch/], ['ar', /ولم يُنفَّذ.*لم يُبلَّغ أحد/s]] as const) {
    const h = await caseBench(ESCALATES, [], null);
    const { response } = await escalate(h, { locale });
    assert.equal(response.status, 'handed_off');
    assert.match(response.text, words);
    assert.equal((await h.all()).length, 0);
    assert.doesNotMatch(h.storage.written(), /runtime\.case|"message":\{"text"/);
  }
});

test('what policy sends to a person opens a case with what was said, and only then the customer is told', async () => {
  const h = await caseBench(ESCALATES);
  await h.tell('where is order ab-1001?');
  const { response } = await escalate(h);
  const state = await h.only();
  assert.equal(response.status, 'handed_off');
  assert.match(response.text, /was not carried out: Add a note\. Your request is in the queue “Returns” now\. Nobody has taken it yet\. No other request there has waited longer\./);
  assert.deepEqual([state.phase, state.queue, state.opening.customerId, state.reasons[0]?.why, state.reasons[0]?.action], ['waiting', 'returns', 'cust-7', 'policy', 'orders.note']);
  assert.ok(response.receiptIds.includes(state.reasons[0]?.receipt ?? '-'));
  assert.deepEqual(state.lines.map(({ from }) => from), ['customer', 'assistant', 'customer', 'assistant', 'customer', 'assistant']);
  assert.deepEqual(state.lines.filter(({ from }) => from === 'customer').map(({ text }) => text), ['where is order ab-1001?', NOTE, 'yes']);
  assert.deepEqual(state.lines[1]?.deeds?.map(({ action, outcome }) => [action, outcome]), [['orders.status', 'done']]);
  assert.equal(state.lines.at(-1)?.deeds?.at(-1)?.outcome, 'passed_on');
  assert.equal(state.opening.missing, undefined);
  const [opened] = audits(h, 'runtime.case.opened');
  assert.deepEqual([opened?.data?.['queue'], opened?.data?.['why']], ['returns', 'policy']);
  // The ledger has no word of it, and nothing has the id of the session.
  assert.equal(JSON.stringify(h.ledger).includes('leave it at the door'), false);
  assert.equal(JSON.stringify([state, await h.cases.rows(SHOP, {})]).includes('s-1"'), false);
});

test('a queue nobody serves, and none at all, go to the standard one, and the case says what was asked for', async () => {
  for (const queue of ['card-things', undefined]) {
    const h = await caseBench({ outcome: (request, executed) => (request.actionId === 'orders.note' ? { status: 'escalated', receiptId: 'rcpt-1', ...(queue === undefined ? {} : { queue }) } : executed()) });
    assert.match((await escalate(h)).response.text, /“Customer service”/);
    const state = await h.only();
    assert.deepEqual([state.queue, state.reasons[0]?.asked], ['service', queue]);
  }
});

test('a workflow that comes to its step for a person opens a case, with the customer there and without', async () => {
  const withThem = await caseBench({}, [HANDOFF]);
  await withThem.begin('to-person');
  await withThem.look();
  const state = await withThem.only();
  assert.deepEqual([state.queue, state.reasons[0]?.why, state.reasons[0]?.run, state.opening.session], ['returns', 'workflow', 'run_1', undefined]);
  assert.deepEqual((await withThem.run()).said, ['A colleague will help.', 'Your request is in the queue “Returns” now. Nobody has taken it yet. No other request there has waited longer.']);
  const without = await caseBench({}, [HANDOFF], null);
  await without.begin('to-person');
  await without.look();
  assert.deepEqual((await without.run()).said, ['A colleague will help.', 'Nobody was told of it by this message. Please get in touch with a member of staff yourself.']);
  assert.equal((await without.all()).length, 0);
});

test('a run finds what was said in the conversations of its customer, and not in those of another', async () => {
  const h = await caseBench({}, [HANDOFF]);
  await h.tell('where is order ab-1001?', { sessionId: 's-2' });
  await h.tell('where is order ab-9999?', { sessionId: 's-3', customer: { id: 'cust-8', authLevel: 'authenticated' } });
  await h.begin('to-person');
  await h.look();
  assert.deepEqual((await h.only()).lines.filter(({ from }) => from === 'customer').map(({ text }) => text), ['where is order ab-1001?']);
});

test('one more request for a person is added to the case there is', async () => {
  const h = await caseBench(ESCALATES, [HANDOFF]);
  await escalate(h);
  const { response } = await escalate(h, { sessionId: 's-2' });
  assert.match(response.text, /It was added to your request in the queue “Returns”/);
  await h.begin('to-person');
  await h.look();
  const state = await h.only();
  assert.deepEqual(state.reasons.map(({ why }) => why), ['policy', 'policy', 'workflow']);
  assert.equal(new Set(state.lines.map(({ key }) => key)).size, state.lines.length, 'no line twice');
});

test('while a case waits the assistant goes on, what is said is added, and the answer ends with where it stands', async () => {
  const h = await caseBench(ESCALATES);
  await escalate(h);
  const { response } = await h.tell('where is order ab-1001?', { sessionId: 's-9' });
  assert.equal(response.status, 'answered');
  assert.match(response.text, /shipped[\s\S]*Your request is still in the queue “Returns”\. Nobody has taken it yet\. No other request there has waited longer\.$/);
  const { lines } = await h.only();
  assert.deepEqual(lines.slice(-2).map(({ from, text }) => [from, text.includes('ab-1001')]), [['customer', true], ['assistant', true]]);
  assert.equal(lines.at(-1)?.text.includes('Nobody has taken it'), false, 'where it stands is no news to the person');
  // Somebody else hears nothing of it.
  assert.doesNotMatch((await h.tell('where is order ab-1001?', { sessionId: 's-10', customer: { id: 'cust-8', authLevel: 'authenticated' } })).response.text, /queue/);
});

test('how many wait longer is said, and when somebody is there by the hours that are set, and no more', async () => {
  const hours = { mon: [['09:00', '17:00']], thu: [['09:00', '10:00']] };
  const queues = { ...QUEUES, queues: [{ name: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' } }, { name: 'returns', title: { en: 'Returns', ar: 'المرتجعات' }, hours }] } as JsonObject;
  // The clock of the tests begins on a Thursday at noon in the time zone of the tenant.
  const h = await caseBench(ESCALATES, [], queues);
  for (const id of ['cust-1', 'cust-2']) {
    await escalate(h, { sessionId: id, customer: { id, authLevel: 'authenticated' } });
    h.clock.advance(1000);
  }
  const { response } = await escalate(h);
  assert.match(response.text, /Requests there that have waited longer: 2\. By its hours, nobody is there at the moment\. They begin again: Monday at 09:00\.$/);
  assert.match((await escalate(h, { sessionId: 's-4', locale: 'ar', customer: { id: 'cust-4', authLevel: 'authenticated' } })).response.text, /الاثنين الساعة 09:00/);
  h.clock.advance(4 * DAY - 2 * HOUR);
  assert.doesNotMatch((await h.tell('where is order ab-1001?')).response.text, /hours|minutes/, 'on Monday at ten somebody is there, and no time is promised');
});

test('when it cannot be kept, or no place is left, the customer is told that nobody has it', async () => {
  const full = await caseBench(ESCALATES);
  for (let index = 0; index < 500; index += 1) await full.storage.kv.set(SHOP, 'runtime.open_cases', `p.${index}`, { open: `case_${index}` });
  assert.match((await escalate(full)).response.text, /could not be passed on, so nobody has it\. Please get in touch/);
  assert.equal((await full.all()).length, 0);
});

test('whichever write fails, what the customer is told of the case is what is true of it', async () => {
  for (const how of ['down', 'once', 'after'] as const) {
    let reached = 0;
    for (let at = 1; ; at += 1) {
      const h = await caseBench(ESCALATES);
      h.storage.countNotes = true;
      const { response: asked } = await h.tell(NOTE);
      [h.storage.failAt, h.storage.failHow] = [h.storage.writes + at, how];
      const { response } = await h.tell(asked.status === 'needs_confirmation' ? pressOn(asked, 'confirm') : 'yes');
      const failed = how === 'down' ? h.storage.writes >= (h.storage.failAt ?? Infinity) : h.storage.failAt === undefined;
      h.storage.failAt = undefined;
      const { cases } = h;
      for (const { payload } of h.storage.caseJobs.splice(0)) await cases.settle(SHOP, String(payload['caseId']));
      const kept = (await h.all()).length;
      assert.ok(kept <= 1, `${how} ${at}`);
      if (/in the queue/.test(response.text)) assert.equal(kept, 1, `${how} ${at}: ${response.text}`);
      if (/nobody has it|Nobody was told/.test(response.text)) assert.equal(kept, 0, `${how} ${at}: ${response.text}`);
      if (!failed) break;
      reached += 1;
    }
    assert.ok(reached > 12, String(reached));
  }
});

test('a turn that is taken up again finds the case it opened, at whatever write it stopped', async () => {
  for (let at = 1; ; at += 1) {
    const h = await caseBench(ESCALATES);
    await h.tell(NOTE);
    [h.storage.failAt, h.storage.failHow] = [h.storage.writes + at, 'hang'];
    const hung = h.storage.hung;
    void h.tell('yes');
    for (let wait = 0; wait < 400 && h.storage.hung === hung && h.storage.failAt !== undefined; wait += 1) await new Promise((resolve) => setImmediate(resolve));
    if (h.storage.hung === hung) break;
    h.clock.advance(130_000);
    await h.tell('where is order ab-1001?', {}, h.node({ nodeId: 'node-b' }));
    for (const { payload } of h.storage.caseJobs.splice(0)) await h.cases.settle(SHOP, String(payload['caseId']));
    const all = await h.all();
    assert.ok(all.length <= 1, `${at}: ${all.length}`);
    if (h.requests.some(({ actionId }) => actionId === 'orders.note') && all[0]) assert.equal(new Set(all[0].lines.map(({ key }) => key)).size, all[0].lines.length, String(at));
  }
});

test('taking the queues away stops new cases, and what is open goes on', async () => {
  const h = await caseBench(ESCALATES);
  await escalate(h);
  await named(h.runtime, null);
  assert.match((await h.tell('where is order ab-1001?')).response.text, /still in the queue/);
  assert.match((await escalate(h, { sessionId: 's-5', customer: { id: 'cust-5', authLevel: 'authenticated' } })).response.text, /Nobody was told/);
  assert.equal((await h.all()).length, 1);
});

test('what was refused, declined or left unknown is on the case as such', async () => {
  const outcomes: HarnessOptions = { outcome: (request, executed) => {
    if (request.actionId === 'orders.note') return ESCALATES.outcome?.(request, executed) ?? executed();
    if (request.actionId === 'orders.status') return { status: 'denied', receiptId: 'rcpt-d', reasons: [], error: { code: 'policy_denied', message: 'no', retryable: false } };
    return executed();
  } };
  const h = await caseBench(outcomes);
  await h.tell('where is order ab-1001?');
  await h.tell('cancel order ab-1001');
  await h.tell('no');
  await escalate(h);
  const deeds = (await h.only()).lines.flatMap((line) => line.deeds ?? []).map(({ action, outcome, reason }) => [action, outcome, reason]);
  assert.deepEqual(deeds.slice(0, 1), [['orders.status', 'refused', 'policy_denied']]);
  assert.ok(deeds.some(([action, outcome, reason]) => action === 'orders.cancel' && outcome === 'refused' && reason === 'declined'), JSON.stringify(deeds));
});

/** As many lines of the customer as leave this many places for theirs, and none of the last ones, which are for staff. */
async function filled(h: CaseBench, left: number): Promise<void> {
  const state = await h.only();
  const line = (index: number) => ({ type: 'line' as const, data: { key: `f:${index}`, from: 'customer' as const, text: 'x', at: '2026-12-24T08:00:00.000Z', level: 'authenticated' as const } });
  await h.cases.add(SHOP, state, ...Array.from({ length: 280 - left - state.lines.length }, (_, index) => line(index)));
}

test('one more request for a person on a case that is full keeps its reason, not its message, and the customer reads that', async () => {
  const h = await caseBench(ESCALATES);
  await escalate(h);
  await filled(h, 0);
  const { response } = await escalate(h, { sessionId: 's-2' });
  assert.match(response.text, /has to decide on this[\s\S]*Your request is still in the queue “Returns”[\s\S]*Your request has no room for more messages, so this one was not added\.$/);
  assert.doesNotMatch(response.text, /It was added/);
  const state = await h.only();
  assert.deepEqual([state.lines.length, state.reasons.length], [280, 2]);
  assert.match((await escalate(h, { sessionId: 's-3', locale: 'ar' })).response.text, /لا يتسع طلبك لمزيد من الرسائل/);
  await h.runtime.desk.take(SHOP, state.id, { principal: staff('staff-sara') });
  assert.deepEqual(await h.runtime.desk.send(SHOP, state.id, { principal: staff('staff-sara'), text: 'I am here.', key: 'message-1' }), { sent: true }, 'the room of the staff is there');
});

test('a case holds fifty reasons; who comes after that is told that their message was added, and nothing is said to be added that was not', async () => {
  const h = await caseBench(ESCALATES, [HANDOFF]);
  await escalate(h);
  const reason = (index: number) => ({ type: 'reason' as const, data: { why: 'policy' as const, at: '2026-12-24T08:00:00.000Z', turn: `turn_${index}` } });
  await h.cases.add(SHOP, await h.only(), ...Array.from({ length: 49 }, (_, index) => reason(index)));
  const { response } = await escalate(h, { sessionId: 's-2' });
  assert.equal((await h.only()).reasons.length, 50);
  assert.equal((await h.only()).lines.some(({ text }) => text === 'yes' || text === NOTE), true);
  assert.match(response.text, /It was added to your request/);
  assert.doesNotMatch(response.text, /no room/);
  // A workflow brings no message. Nothing of it is on the case, and nobody has less room for messages.
  await h.begin('to-person');
  await h.look();
  assert.match((await h.run()).said.join(' '), /Your request is still in the queue/);
  assert.doesNotMatch((await h.run()).said.join(' '), /It was added|no room/);
  await h.runtime.desk.take(SHOP, (await h.only()).id, { principal: staff('staff-sara') });
  await h.begin('to-person', { id: 'run_2' });
  await h.look();
  assert.match((await h.run()).said.join(' '), /A person from “Returns” answers you/);
  assert.doesNotMatch((await h.run()).said.join(' '), /It was added|no room/);
});

test('when the message still fits and the answer does not, the message is there, and nothing is said that is not so', async () => {
  const h = await caseBench(ESCALATES);
  await escalate(h);
  await filled(h, 1);
  const { response } = await h.tell('where is order ab-1001?');
  assert.doesNotMatch(response.text, /no room/);
  const { lines } = await h.only();
  assert.deepEqual([lines.length, lines.at(-1)?.from, lines.at(-1)?.text], [280, 'customer', 'where is order ab-1001?']);
  assert.match((await h.tell('where is order ab-1002?')).response.text, /no room for more messages, so this one was not added\.$/);
  assert.equal((await h.only()).lines.length, 280);
});
