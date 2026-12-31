/** What a member of staff does with a case, and what they may not. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode, PlatformError } from '@ameen/kernel';
import { caseQuery } from '../src/cases/detail.js';
import { ESCALATES, MINUTE, SHOP, caseBench, named, type CaseBench } from './cases-kit.js';
import { audits } from './harness.js';
import { PAUSE, staff } from './runs-kit.js';

const NOTE = 'order note: leave it at the door';
const SARA = { principal: staff('staff-sara') };
const OMAR = { principal: staff('staff-omar') };
let made = 0;
const key = (): string => `message-${(made += 1)}`;
const fails = (code: ErrorCode, reason: string) => (error: unknown): boolean => {
  const { code: was, details } = error as PlatformError;
  assert.deepEqual([was, details?.['reason']], [code, reason]);
  return true;
};
async function waiting(changes = {}): Promise<CaseBench & { readonly id: string }> {
  const h = await caseBench(ESCALATES);
  await h.tell(NOTE, changes);
  await h.tell('yes', changes);
  return { ...h, id: (await h.only()).id };
}
const lastText = (h: CaseBench) => h.tell('and?').then(({ response }) => (response.handoff?.messages ?? []).map(({ text }) => text));

test('a person takes a case, answers, notes something and ends it, and the ledger has every act before it held', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  await desk.take(SHOP, h.id, SARA);
  assert.deepEqual(await desk.send(SHOP, h.id, { ...SARA, text: '  Your note is on the order.  ', key: key() }), { sent: true });
  await desk.note(SHOP, h.id, { ...SARA, text: 'Called the driver.' });
  await desk.end(SHOP, h.id, { ...SARA, as: 'solved', note: 'Nothing left to do.' });
  const state = await h.only();
  assert.deepEqual([state.phase, state.end, state.notes.map(({ text, by }) => [text, by])], ['closed', 'solved', [['Called the driver.', 'staff-sara'], ['Nothing left to do.', 'staff-sara']]]);
  assert.deepEqual(state.lines.filter(({ from }) => from === 'staff').map(({ text, by, level }) => [text, by, level]), [['Your note is on the order.', 'staff-sara', 'authenticated']]);
  const told = h.ledger.filter(({ type }) => type.startsWith('runtime.case.'));
  assert.deepEqual(told.map(({ type }) => type), ['runtime.case.opened', 'runtime.case.taken', 'runtime.case.message', 'runtime.case.note', 'runtime.case.closed']);
  for (const { actor } of told.slice(1)) assert.deepEqual(actor, { kind: 'staff', id: 'staff-sara' });
  assert.doesNotMatch(JSON.stringify(told), /Your note|Called the driver|Nothing left/, 'and no word of what was written');
  assert.deepEqual(await lastText(h), ['A person from “Returns” answers you from here on, and not the automated assistant.', 'Your note is on the order.', 'The person from “Returns” has ended your request. The automated assistant answers you again. It does not know what the person wrote.']);
});

test('of two people who take a case at once, one has it, and the other is told', async () => {
  const h = await waiting();
  const [one, two] = [h.runtime, h.node({ identity: { authorize: async () => undefined } })];
  const done = await Promise.allSettled([one.desk.take(SHOP, h.id, SARA), two.desk.take(SHOP, h.id, OMAR)]);
  assert.deepEqual(done.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  const { reason } = done.find((one): one is PromiseRejectedResult => one.status === 'rejected') as PromiseRejectedResult;
  fails('conflict', 'case_taken')(reason);
  assert.equal((await h.only()).said.filter(({ what }) => what === 'taken').length, 1);
  await assert.doesNotReject(h.runtime.desk.take(SHOP, h.id, { principal: staff((await h.only()).holder?.id ?? '') }), 'who has it may press again');
});

test('every act needs the permission at that moment, and a refusal is on the ledger', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  h.denied.add('staff-sara:conversations.handle');
  await assert.rejects(desk.take(SHOP, h.id, SARA), { code: 'forbidden' });
  await assert.rejects(desk.take(SHOP, h.id, { principal: staff('a-customer', { kind: 'customer' }) }), fails('forbidden', 'not_staff'));
  await assert.rejects(desk.take(SHOP, h.id, { principal: staff('staff-other', { tenantId: 'demo-hotel' as never }) }), fails('forbidden', 'not_staff'));
  h.denied.clear();
  await desk.take(SHOP, h.id, SARA);
  h.denied.add('staff-sara:conversations.handle');
  const acts = [() => desk.still(SHOP, h.id, SARA), () => desk.note(SHOP, h.id, { ...SARA, text: 'x' }), () => desk.send(SHOP, h.id, { ...SARA, text: 'x', key: key() }), () => desk.putBack(SHOP, h.id, SARA), () => desk.end(SHOP, h.id, { ...SARA, as: 'solved' })];
  for (const act of acts) await assert.rejects(act(), { code: 'forbidden' });
  assert.deepEqual(audits(h, 'runtime.case.refused').map(({ data }) => data?.['act']), ['take', 'take', 'take', 'still', 'note', 'message', 'put_back', 'end']);
  assert.equal((await h.only()).phase, 'taken');
});

test('nobody takes a case of their own, through whatever they signed in with', async () => {
  const h = await caseBench(ESCALATES);
  const customer = { customer: { id: 'staff-sara', authLevel: 'authenticated' as const } };
  await h.tell(NOTE, customer);
  await h.tell('yes', customer);
  const { id } = await h.only();
  await assert.rejects(h.runtime.desk.take(SHOP, id, SARA), fails('forbidden', 'own_case'));
  await assert.rejects(h.runtime.desk.take(SHOP, id, { principal: staff('staff-tool', { responsible: { kind: 'staff', id: 'staff-sara' } as never }) }), fails('forbidden', 'own_case'));
  assert.deepEqual(audits(h, 'runtime.case.refused').map(({ data }) => data?.['reason']), ['own_case', 'own_case']);
  await h.runtime.desk.take(SHOP, id, OMAR);
});

test('only who has the case does anything in it, and nobody when nobody has it', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  const acts = (by: typeof SARA) => [() => desk.still(SHOP, h.id, by), () => desk.note(SHOP, h.id, { ...by, text: 'x' }), () => desk.send(SHOP, h.id, { ...by, text: 'x', key: key() }), () => desk.putBack(SHOP, h.id, by), () => desk.end(SHOP, h.id, { ...by, as: 'solved' as const })];
  for (const act of acts(SARA)) await assert.rejects(act(), fails('conflict', 'case_not_taken'));
  await desk.take(SHOP, h.id, SARA);
  for (const act of acts(OMAR)) await assert.rejects(act(), fails('forbidden', 'case_not_yours'));
  await desk.end(SHOP, h.id, { ...SARA, as: 'to_assistant' });
  for (const act of acts(SARA)) await assert.rejects(act(), fails('conflict', 'case_ended'));
  await assert.rejects(desk.take(SHOP, h.id, SARA), fails('conflict', 'case_ended'));
  await assert.rejects(desk.take(SHOP, 'case_nothing', SARA), fails('not_found', 'case_unknown'));
  await assert.rejects(desk.get(SHOP, 'case_nothing', SARA), fails('not_found', 'case_unknown'));
});

test('a card number and a secret are never sent, and personal data that is not known from the case only when somebody says that it belongs there', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  await desk.take(SHOP, h.id, SARA);
  await h.tell('you can reach me at sam@shop.example or 050 123 4567');
  const send = (text: string, more = {}) => desk.send(SHOP, h.id, { ...SARA, text, key: key(), ...more });
  assert.deepEqual(await send('The card is 4111 1111 1111 1111.', { belongs: true }), { sent: false, why: 'card_number' });
  assert.deepEqual(await send('The card is 4111\u200b1111\u200b1111\u200b1111.', { belongs: true }), { sent: false, why: 'card_number' });
  assert.deepEqual(await send('password: hunter2hunter2', { belongs: true }), { sent: false, why: 'secret' });
  assert.deepEqual(await send('We will write to Sam@shop.example or call 0501234567.'), { sent: true }, 'the customer said it themselves');
  assert.deepEqual(await send('We will write to kim@other.example.'), { sent: false, why: 'belongs_here', kinds: ['email'] });
  assert.deepEqual(await send('We will write to kim@other.example.', { belongs: true }), { sent: true });
  assert.deepEqual((await send('Or to kim@other.example.')).sent, false, 'a slip of one message is not known to the next');
  assert.deepEqual((await h.only()).lines.filter(({ from }) => from === 'staff').length, 2);
  assert.deepEqual(audits(h, 'runtime.case.message.held').map(({ data }) => data?.['why']), ['card_number', 'card_number', 'secret', 'belongs_here', 'belongs_here']);
  assert.deepEqual(audits(h, 'runtime.case.message').map(({ data }) => data?.['belongs']), [undefined, ['email']]);
  assert.doesNotMatch(JSON.stringify(h.ledger) + h.storage.dump(), /4111|hunter2/);
});

test('what the customer is known by and what they wrote in other digits is known; signs nobody sees hide nothing', async () => {
  const h = await caseBench(ESCALATES);
  const customer = { customer: { id: '+971501234567', authLevel: 'authenticated' as const } };
  await h.tell(NOTE, customer);
  await h.tell('yes', customer);
  const { id } = await h.only();
  await h.runtime.desk.take(SHOP, id, SARA);
  await h.tell('my number at work is ٠٥٥ ٩٨٧ ٦٥٤٣', customer);
  const send = (text: string) => h.runtime.desk.send(SHOP, id, { ...SARA, text, key: key() });
  assert.deepEqual(await send('We call +971501234567.'), { sent: true });
  assert.deepEqual(await send('We call 0559876543.'), { sent: true });
  assert.deepEqual(await send('We write to kim\u200b@other.example.'), { sent: false, why: 'belongs_here', kinds: ['email'] });
  assert.deepEqual(await send('pass\u200bword: hunter2hunter2'), { sent: false, why: 'secret' });
  assert.deepEqual(await send('We call +97155\u200b1112\u200b223.'), { sent: false, why: 'belongs_here', kinds: ['phone'] });
});

test('a message is sent once however often it is pressed, and has a length', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  await desk.take(SHOP, h.id, SARA);
  const one = { ...SARA, text: 'Hello.', key: key() };
  await Promise.all([desk.send(SHOP, h.id, one), desk.send(SHOP, h.id, one)]);
  assert.deepEqual(await desk.send(SHOP, h.id, one), { sent: true });
  await assert.rejects(desk.send(SHOP, h.id, { ...one, text: 'Other.' }), fails('conflict', 'key_used'));
  assert.equal((await h.only()).lines.filter(({ from }) => from === 'staff').length, 1);
  for (let count = 0; count < 50; count += 1) await desk.note(SHOP, h.id, { ...SARA, text: `Note ${count}` });
  await assert.rejects(desk.note(SHOP, h.id, { ...SARA, text: 'One more' }), fails('conflict', 'case_no_room'));
  await assert.rejects(desk.end(SHOP, h.id, { ...SARA, as: 'left' as never }), fails('validation_failed', 'end_unknown'));
  const line = { type: 'line' as const, data: { from: 'staff' as const, text: 'x', at: new Date(h.clock.now()).toISOString(), level: 'authenticated' as const, by: 'staff-sara' } };
  const state = await h.only();
  await h.cases.add(SHOP, state, ...Array.from({ length: 299 - state.lines.length }, (_none, index) => ({ ...line, data: { ...line.data, key: `w:many-${index}` } })));
  assert.deepEqual(await desk.send(SHOP, h.id, { ...SARA, text: 'The last one.', key: key() }), { sent: true });
  await assert.rejects(desk.send(SHOP, h.id, { ...SARA, text: 'One more.', key: key() }), fails('conflict', 'case_no_room'));
  for (const text of ['', '   ', 'x'.repeat(2001)]) await assert.rejects(desk.send(SHOP, h.id, { ...SARA, text, key: key() }), fails('validation_failed', 'message_invalid'));
  await assert.rejects(desk.send(SHOP, h.id, { ...SARA, text: 'x', key: 'k' }), fails('validation_failed', 'key_invalid'));
  await assert.rejects(desk.note(SHOP, h.id, { ...SARA, text: 'x'.repeat(1001) }), fails('validation_failed', 'note_invalid'));
  await assert.rejects(desk.note(SHOP, h.id, { ...SARA, text: 'Paid with 4111 1111 1111 1111' }), fails('validation_failed', 'note_has_card_number'));
  await assert.rejects(desk.end(SHOP, h.id, { ...SARA, as: 'solved', note: 'Paid with 4111 1111 1111 1111' }), fails('validation_failed', 'note_has_card_number'));
});

test('a case that was put back keeps its place, goes to another queue when one is named, and carries the note', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  h.clock.advance(5 * MINUTE);
  await h.tell(NOTE, { sessionId: 's-8', customer: { id: 'cust-8', authLevel: 'authenticated' } });
  await h.tell('yes', { sessionId: 's-8', customer: { id: 'cust-8', authLevel: 'authenticated' } });
  h.clock.advance(5 * MINUTE);
  await desk.take(SHOP, h.id, SARA);
  await assert.rejects(desk.putBack(SHOP, h.id, { ...SARA, queue: 'nowhere' }), fails('validation_failed', 'queue_unknown'));
  await desk.putBack(SHOP, h.id, { ...SARA, note: 'Needs somebody who knows returns.' });
  assert.deepEqual((await desk.list(SHOP, { ...SARA, queue: 'returns' })).items.map(({ id }) => id === h.id), [true, false], 'before the one that came later');
  await desk.take(SHOP, h.id, OMAR);
  await desk.putBack(SHOP, h.id, { ...OMAR, queue: 'service' });
  const state = (await h.all()).find(({ id }) => id === h.id);
  assert.deepEqual([state?.phase, state?.queue, state?.holder, state?.notes.map(({ text }) => text)], ['waiting', 'service', undefined, ['Needs somebody who knows returns.']]);
  const { response } = await h.tell('where is order ab-1001?');
  assert.equal(response.status, 'answered', 'the assistant is there until somebody takes it');
  assert.match((response.handoff?.messages ?? []).map(({ text }) => text).join(' '), /back in the queue “Customer service”/);
});

test('a list names no customer and says what is needed to choose; a case says who has it and what comes next', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  const [row, ...more] = (await desk.list(SHOP, SARA)).items;
  assert.equal(more.length, 0);
  assert.deepEqual([row?.id, row?.state, row?.queue, row?.yours, row?.reasons[0]?.why, row?.last?.from], [h.id, 'waiting', 'returns', false, 'policy', 'assistant']);
  assert.doesNotMatch(JSON.stringify(row), /cust-7|leave it/);
  await desk.take(SHOP, h.id, SARA);
  assert.deepEqual((await desk.list(SHOP, SARA)).items, []);
  assert.deepEqual((await desk.list(SHOP, { ...SARA, state: 'taken' })).items.map(({ yours }) => yours), [true]);
  assert.deepEqual((await desk.list(SHOP, { ...OMAR, state: 'taken' })).items.map(({ yours }) => yours), [false]);
  assert.equal(caseQuery({ limit: 5000 }).limit, 100);
  await assert.rejects(desk.list(SHOP, { ...SARA, state: 'x' }), fails('validation_failed', 'state_unknown'));
  await h.tell('hello?', { sessionId: 's-5' });
  const detail = await desk.get(SHOP, h.id, SARA);
  assert.deepEqual([detail.yours, detail.customerId, detail.lines.at(-1)?.text, detail.due?.what, detail.behindSignIn], [true, 'cust-7', 'hello?', 'not_in_time', false]);
  assert.equal((await desk.get(SHOP, h.id, OMAR)).yours, false);
  await desk.send(SHOP, h.id, { ...SARA, text: 'Hello.', key: key() });
  assert.equal((await desk.get(SHOP, h.id, SARA)).lines.at(-1)?.fetched, false);
  await h.tell('thanks');
  assert.equal((await desk.get(SHOP, h.id, SARA)).lines.find(({ from }) => from === 'staff')?.fetched, true);
});

test('the person sees that the customer cannot read them yet, and which workflows of theirs run', async () => {
  const h = await caseBench(ESCALATES, [PAUSE]);
  const high = { customer: { id: 'cust-7', authLevel: 'step_up' as const } };
  await h.tell(NOTE, high);
  await h.tell('yes', high);
  await h.begin('pause');
  const { id } = await h.only();
  await h.runtime.desk.take(SHOP, id, SARA);
  await h.tell('it is me again', { sessionId: 's-2' });
  await h.runtime.desk.send(SHOP, id, { ...SARA, text: 'Good news.', key: key() });
  const detail = await h.runtime.desk.get(SHOP, id, SARA);
  assert.deepEqual([detail.behindSignIn, detail.level, detail.lines.at(-1)?.level, detail.runs.map(({ title }) => title['en'])], [true, 'step_up', 'step_up', ['Pause a delivery']]);
});

test('one person has ten cases at most', async () => {
  const h = await caseBench(ESCALATES);
  for (let index = 0; index < 11; index += 1) {
    const changes = { sessionId: `s-${index}`, customer: { id: `c-${index}`, authLevel: 'authenticated' as const } };
    await h.tell(NOTE, changes);
    await h.tell('yes', changes);
  }
  const ids = (await h.all()).map(({ id }) => id);
  for (const id of ids.slice(0, 10)) await h.runtime.desk.take(SHOP, id, SARA);
  await assert.rejects(h.runtime.desk.take(SHOP, ids[10] ?? '', SARA), fails('conflict', 'case_too_many'));
  await h.runtime.desk.take(SHOP, ids[10] ?? '', OMAR);
});

test('while everything is stopped a case can be looked at, put back and ended, and nothing goes out; safe mode changes nothing', async () => {
  const h = await waiting();
  const { desk, switches } = h.runtime;
  const mode = (to: 'normal' | 'safe' | 'stopped') => switches.set(SHOP, { mode: to, by: { kind: 'staff', id: 'staff-ops' }, reason: 'a test' });
  await mode('safe');
  await desk.take(SHOP, h.id, SARA);
  assert.deepEqual(await desk.send(SHOP, h.id, { ...SARA, text: 'Hello.', key: key() }), { sent: true });
  await mode('stopped');
  await assert.rejects(desk.send(SHOP, h.id, { ...SARA, text: 'Hello again.', key: key() }), fails('unavailable', 'stopped'));
  assert.equal((await desk.get(SHOP, h.id, SARA)).yours, true);
  await desk.putBack(SHOP, h.id, SARA);
  await assert.rejects(desk.take(SHOP, h.id, SARA), fails('unavailable', 'stopped'));
  await mode('normal');
  await desk.take(SHOP, h.id, SARA);
  await mode('stopped');
  await desk.end(SHOP, h.id, { ...SARA, as: 'solved' });
  assert.equal((await h.only()).phase, 'closed');
});

test('while nobody can say how the tenant is served, nothing goes out', async () => {
  const h = await waiting();
  const { kv } = h.storage as { kv: { get: (...given: never[]) => Promise<unknown> } };
  const get = kv.get.bind(kv);
  kv.get = async (...given) => ((given as readonly unknown[])[1] === 'runtime.switches' ? Promise.reject(new Error('down')) : get(...given));
  await assert.rejects(h.runtime.desk.take(SHOP, h.id, SARA), fails('unavailable', 'stopped'));
});

test('a case whose customer was erased is gone for who has it', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.personal.source.erase?.(SHOP, 'cust-7');
  await assert.rejects(h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Hello.', key: key() }), fails('not_found', 'case_unknown'));
  await h.work();
  assert.doesNotMatch(h.storage.dump(), /cust-7|leave it at the door/);
});

test('a change of the queues while a person has a case leaves it as it is', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await named(h.runtime, null);
  assert.deepEqual(await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Hello.', key: key() }), { sent: true });
  await h.runtime.desk.putBack(SHOP, h.id, SARA);
  assert.deepEqual([(await h.only()).phase, (await h.only()).queue], ['waiting', 'returns']);
});

test('a case holds fifty notes, however they are given, and putting it back and ending it always work', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  await desk.take(SHOP, h.id, SARA);
  for (let index = 0; index < 50; index += 1) await desk.note(SHOP, h.id, { ...SARA, text: `Note ${index}.` });
  await assert.rejects(desk.note(SHOP, h.id, { ...SARA, text: 'One more.' }), fails('conflict', 'case_no_room'));
  assert.deepEqual(await desk.putBack(SHOP, h.id, { ...SARA, note: 'Too much.' }), { noteKept: false });
  assert.deepEqual([(await h.only()).phase, (await h.only()).notes.length], ['waiting', 50]);
  await desk.take(SHOP, h.id, SARA);
  assert.deepEqual(await desk.end(SHOP, h.id, { ...SARA, as: 'solved', note: 'Done.' }), { noteKept: false });
  assert.deepEqual([(await h.only()).phase, (await h.only()).notes.length], ['closed', 50]);
  assert.deepEqual(audits(h, 'runtime.case.closed').map(({ data }) => [data?.['note'], data?.['noteNotKept']]), [[0, true]]);
});

test('a note that is pressed twice is there once, and one of a colleague with the same words is another', async () => {
  const h = await waiting();
  const { desk } = h.runtime;
  await desk.take(SHOP, h.id, SARA);
  await Promise.all([1, 2].map(() => desk.note(SHOP, h.id, { ...SARA, text: 'Called the driver.' })));
  await desk.note(SHOP, h.id, { ...SARA, text: ' Called the driver. ' });
  assert.equal((await h.only()).notes.length, 1);
  h.clock.advance(10 * MINUTE);
  await desk.note(SHOP, h.id, { ...SARA, text: 'Called the driver.' });
  assert.equal((await h.only()).notes.length, 2, 'they called once more');
  assert.equal((await h.only()).holder?.actedAt, new Date(h.clock.now()).toISOString(), 'and were there');
  h.clock.advance(-5 * MINUTE);
  await desk.note(SHOP, h.id, { ...SARA, text: 'Called the driver.' });
  assert.equal((await h.only()).notes.length, 3, 'a clock that was set back loses no note');
  h.clock.advance(5 * MINUTE);
  await desk.putBack(SHOP, h.id, SARA);
  await desk.take(SHOP, h.id, OMAR);
  await desk.note(SHOP, h.id, { ...OMAR, text: 'Called the driver.' });
  assert.deepEqual((await h.only()).notes.map(({ by }) => by), ['staff-sara', 'staff-sara', 'staff-sara', 'staff-omar']);
});

test('an act that is tried again because the customer wrote meanwhile is on the ledger once', async () => {
  const acts = {
    'runtime.case.taken': (h: Awaited<ReturnType<typeof waiting>>) => h.runtime.desk.take(SHOP, h.id, SARA),
    'runtime.case.message': (h: Awaited<ReturnType<typeof waiting>>) => h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Your note is on the order.', key: 'message-1' }),
    'runtime.case.note': (h: Awaited<ReturnType<typeof waiting>>) => h.runtime.desk.note(SHOP, h.id, { ...SARA, text: 'Called the driver.' }),
    'runtime.case.released': (h: Awaited<ReturnType<typeof waiting>>) => h.runtime.desk.putBack(SHOP, h.id, SARA),
    'runtime.case.closed': (h: Awaited<ReturnType<typeof waiting>>) => h.runtime.desk.end(SHOP, h.id, { ...SARA, as: 'solved' }),
  };
  for (const [type, act] of Object.entries(acts)) {
    const h = await waiting();
    if (type !== 'runtime.case.taken') await h.runtime.desk.take(SHOP, h.id, SARA);
    const { events } = h.storage;
    const append = events.append.bind(events);
    let left = 3;
    // The customer is quicker, three times.
    events.append = async (scope, stream, given, options) => {
      if (stream === `runtime.case.${h.id}` && left > 0) {
        left -= 1;
        await append(scope, stream, [{ type: 'line', data: { key: `q:${left}`, from: 'customer', text: 'Hello?', at: '2026-12-24T08:00:00.000Z', level: 'authenticated' } }]);
      }
      return append(scope, stream, given, options);
    };
    await act(h);
    assert.equal(left, 0, type);
    assert.equal(audits(h, type).length, 1, type);
  }
});

test('a message needs the level the case has when it is written, and not the one it was opened with', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.tell('it is me', { sessionId: 's-2', customer: { id: 'cust-7', authLevel: 'step_up' } });
  assert.deepEqual([(await h.only()).opening.level, (await h.only()).level], ['authenticated', 'step_up']);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Your balance is as you wrote.', key: 'message-1' });
  assert.equal((await h.only()).lines.at(-1)?.level, 'step_up');
  assert.deepEqual(audits(h, 'runtime.case.message').map(({ data }) => data?.['signIn']), ['step_up']);
  const low = (await h.tell('hello?')).response;
  assert.doesNotMatch(JSON.stringify(low), /as you wrote/);
  assert.match(low.handoff?.signIn ?? '', /sign in/);
});
