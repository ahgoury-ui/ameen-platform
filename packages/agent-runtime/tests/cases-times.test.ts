/** What happens to a case though nobody does anything, and how a message goes out by itself. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HandoffMessage, OutboundPort } from '@ameen/kernel';
import { DAY, ESCALATES, HOUR, MINUTE, QUEUES, SHOP, caseBench, type CaseBench } from './cases-kit.js';
import { audits, type HarnessOptions } from './harness.js';
import { staff } from './runs-kit.js';

const NOTE = 'order note: leave it at the door';
const SARA = { principal: staff('staff-sara') };
async function waiting(changes = {}, options: HarnessOptions = {}, queues = QUEUES): Promise<CaseBench & { readonly id: string }> {
  const h = await caseBench({ ...ESCALATES, ...options }, [], queues);
  await h.tell(NOTE, changes);
  await h.tell('yes', changes);
  return { ...h, id: (await h.only()).id };
}
/** Time that passes with a worker there. */
async function pass(h: CaseBench, ms: number): Promise<void> {
  const end = h.clock.now() + ms;
  for (;;) {
    await h.work();
    const next = Math.min(...h.storage.caseJobs.map(({ at }) => at));
    if (!(next <= end)) break;
    h.clock.advance(Math.max(1, next - h.clock.now()));
  }
  h.clock.advance(end - h.clock.now());
  await h.work();
}
const words = async (h: CaseBench): Promise<string> => ((await h.tell('where is order ab-1001?')).response.handoff?.messages ?? []).map(({ text }) => text).join(' ');

test('who leaves a customer without an answer for the time that is set loses the case, and anything they do is being there', async () => {
  const h = await waiting({}, {}, { ...QUEUES, answerMinutes: 20 });
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await pass(h, 19 * MINUTE);
  assert.equal((await h.only()).phase, 'taken');
  await h.runtime.desk.still(SHOP, h.id, SARA);
  await pass(h, 19 * MINUTE);
  await h.runtime.desk.note(SHOP, h.id, { ...SARA, text: 'Waiting for the driver.' });
  await pass(h, 19 * MINUTE);
  assert.equal((await h.only()).phase, 'taken');
  await pass(h, 2 * MINUTE);
  const state = await h.only();
  assert.deepEqual([state.phase, state.queue, state.holder], ['waiting', 'returns', undefined]);
  assert.deepEqual(audits(h, 'runtime.case.released').map(({ data }) => [data?.['how'], data?.['had']]), [['not_in_time', 'staff-sara']]);
  assert.match(await words(h), /back in the queue “Returns”, because the person who had it could not go on/);
});

test('the time runs from the message that is unanswered, and not while the customer owes the answer', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Which door?', key: 'message-1' });
  await pass(h, 5 * HOUR);
  assert.equal((await h.only()).phase, 'taken');
  await h.tell('the back door');
  await pass(h, 14 * MINUTE);
  assert.equal((await h.only()).phase, 'taken');
  await pass(h, 2 * MINUTE);
  assert.equal((await h.only()).phase, 'waiting');
});

test('a case nobody takes ends with nobody after the time that is set, and the customer reads that nothing was done', async () => {
  for (const waitHours of [1, 72]) {
    const h = await waiting({}, {}, { ...QUEUES, waitHours });
    await pass(h, waitHours * HOUR - MINUTE);
    assert.equal((await h.only()).phase, 'waiting');
    await pass(h, 2 * MINUTE);
    assert.deepEqual([(await h.only()).phase, (await h.only()).end], ['closed', 'nobody']);
    assert.match(await words(h), /^Nobody took your request in the queue “Returns” in time, and staff did nothing with it\. It has ended\. You can ask for a person again\.$/);
    assert.equal(audits(h, 'runtime.case.closed').length, 1);
  }
});

test('a case that was taken once and then by nobody does not say that staff did nothing', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.desk.putBack(SHOP, h.id, SARA);
  await pass(h, 73 * HOUR);
  assert.match(await words(h), /Nobody took your request in the queue “Returns” again in time/);
});

test('a customer who does not answer for a day has ended it, and none is open for longer than thirty days', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Which door?', key: 'message-1' });
  await pass(h, DAY - MINUTE);
  assert.equal((await h.only()).phase, 'taken');
  await pass(h, 2 * MINUTE);
  assert.equal((await h.only()).end, 'silent');
  const long = await waiting();
  for (let day = 0; day < 31 && (await long.only()).phase !== 'closed'; day += 1) {
    await long.runtime.desk.take(SHOP, long.id, SARA);
    await long.runtime.desk.putBack(SHOP, long.id, SARA);
    await pass(long, DAY);
  }
  assert.deepEqual([(await long.only()).end, (Date.parse((await long.only()).endedAt) - Date.parse((await long.only()).opening.at)) / DAY], ['too_long', 30]);
});

test('the text goes after its time, sooner for somebody who has not signed in, and the list still has the case', async () => {
  const h = await waiting();
  const { customerId: _nobody, lines: _none, ...opening } = { ...(await h.only()).opening, lines: [] };
  await h.cases.open(SHOP, { ...opening, id: 'case_unknown', key: 's.somewhere', level: 'anonymous', lines: (await h.only()).lines });
  const { desk } = h.runtime;
  const texts = async (id: string): Promise<number> => (await h.cases.read(SHOP, id))?.lines.length ?? 0;
  for (const id of [h.id, 'case_unknown']) {
    await desk.take(SHOP, id, SARA);
    await desk.end(SHOP, id, { ...SARA, as: 'solved', note: 'Told the driver.' });
  }
  await pass(h, DAY - MINUTE);
  assert.ok((await texts('case_unknown')) > 0);
  await pass(h, 2 * MINUTE);
  assert.deepEqual([await texts('case_unknown'), (await texts(h.id)) > 0], [0, true]);
  await pass(h, 89 * DAY - 2 * MINUTE);
  assert.ok((await texts(h.id)) > 0);
  await pass(h, 2 * MINUTE);
  for (const id of [h.id, 'case_unknown']) {
    const detail = await desk.get(SHOP, id, SARA);
    assert.deepEqual([detail.lines, detail.notes, detail.textRemoved, detail.end], [[], [], true, 'solved']);
    assert.doesNotMatch(JSON.stringify(await h.storage.events.read(SHOP, `runtime.case.${id}`)), /leave it at the door|Told the driver/);
  }
  assert.equal((await desk.list(SHOP, { ...SARA, state: 'closed' })).items.length, 2);
});

test('text that was not taken out, because the store failed or the process stopped after the case said so, is taken out by the next look', async () => {
  for (const how of ['fails', 'stops'] as const) {
    const h = await waiting();
    await h.runtime.desk.take(SHOP, h.id, SARA);
    await h.runtime.desk.end(SHOP, h.id, { ...SARA, as: 'solved', note: 'Told the driver.' });
    const { events } = h.storage;
    const trim = events.trim.bind(events);
    let missed = 0;
    let stopped = (): void => undefined;
    const reached = new Promise<void>((resolve) => { stopped = resolve; });
    events.trim = async (...args) => {
      if ((missed += 1) > 1) return trim(...args);
      stopped();
      return how === 'fails' ? Promise.reject(new Error('the store stopped')) : new Promise<never>(() => undefined);
    };
    await Promise.race([pass(h, 90 * DAY + MINUTE).catch(() => undefined), reached]);
    assert.equal(missed, 1, how);
    await new Promise((resolve) => setImmediate(resolve));
    const kept = async (): Promise<string> => JSON.stringify(await events.read(SHOP, `runtime.case.${h.id}`));
    assert.match(await kept(), /leave it at the door/, how);
    assert.equal((await h.runtime.desk.get(SHOP, h.id, SARA)).textRemoved, true);
    // The job is there until it is done, and whoever takes it up next finishes it.
    assert.ok(h.storage.caseJobs.length > 0, how);
    await pass(h, 2 * MINUTE);
    assert.doesNotMatch(await kept(), /leave it at the door|Told the driver/, how);
    assert.equal((await h.only()).end, 'solved');
    const count = missed;
    await h.runtime.desk.look(SHOP, { caseId: h.id });
    assert.equal(missed, count, 'and what is gone is not taken out again');
  }
});

test('the act of a person and the job at the same moment: one is first, and the other finds it done', async () => {
  const h = await waiting();
  await h.runtime.desk.take(SHOP, h.id, SARA);
  h.clock.advance(16 * MINUTE);
  const append = h.storage.events.append.bind(h.storage.events);
  let raced = false;
  h.storage.events.append = async (scope, stream, events, options) => {
    if (!raced && stream.startsWith('runtime.case.') && events[0]?.type === 'released') {
      raced = true;
      await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'I am here.', key: 'message-1' });
    }
    return append(scope, stream, events, options);
  };
  await h.work();
  assert.deepEqual([raced, (await h.only()).phase], [true, 'taken'], 'the answer was first, so the case stays');
});

test('jobs come early, late, twice and with a clock that was set back, and the case has always one that waits for its time', async () => {
  const h = await waiting();
  const { at: due } = h.storage.caseJobs.find(({ key }) => key !== undefined) ?? assert.fail('no job for its time');
  for (const at of [due, due, 0, 0]) assert.equal(await h.runtime.desk.look(SHOP, { caseId: h.id, at }), 'nothing');
  h.storage.caseJobs.splice(0);
  await h.runtime.desk.look(SHOP, { caseId: h.id, at: due });
  assert.deepEqual(h.storage.caseJobs.map(({ at }) => at), [due]);
  await h.runtime.desk.look(SHOP, { caseId: h.id, at: due });
  assert.deepEqual(h.storage.caseJobs.map(({ at }) => at), [due, due], 'the one of that very time came too early by this clock: another one is there');
  h.storage.caseJobs.splice(1);
  await h.work();
  assert.ok(h.storage.caseJobs.length <= 1);
  h.clock.advance(80 * HOUR);
  await h.work();
  assert.equal(await h.runtime.desk.look(SHOP, { caseId: h.id, at: due }), 'nothing');
  assert.equal(audits(h, 'runtime.case.closed').length, 1);
  assert.equal(await h.runtime.desk.look(SHOP, { caseId: 'case_gone' }), 'gone');
});

/** A channel that can write to somebody by itself. It keeps each id once, as a real one may. */
function pushing(failures: () => boolean = () => false): { readonly port: OutboundPort; readonly sent: HandoffMessage[]; tries: number } {
  const self = { sent: [] as HandoffMessage[], tries: 0, port: { canSend: (_scope: unknown, { kind }: { kind: string }) => kind === 'push', send: async (_scope: unknown, _to: unknown, message: HandoffMessage) => {
    self.tries += 1;
    if (failures()) throw new Error('not reachable');
    self.sent.push(message);
  } } as OutboundPort };
  return self;
}
const PUSH = { channel: { kind: 'push', address: 'device-1' } };

test('on a channel that can send by itself a message arrives with nobody asking, once and in order', async () => {
  const channel = pushing();
  const h = await waiting(PUSH, { runtime: { outbound: channel.port } });
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Which door?', key: 'message-1' });
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'And when?', key: 'message-2' });
  await h.work();
  await pass(h, MINUTE);
  assert.deepEqual(channel.sent.map(({ text }) => text), ['A person from “Returns” answers you from here on, and not the automated assistant.', 'Which door?', 'And when?']);
  assert.deepEqual((await h.tell('the back door', PUSH)).response.handoff?.messages, [], 'and does not come again with an answer');
  await h.runtime.desk.end(SHOP, h.id, { ...SARA, as: 'solved' });
  await h.work();
  assert.match(channel.sent.at(-1)?.text ?? '', /has ended your request/);
  assert.equal((await h.storage.kv.list(SHOP, 'runtime.open_cases', {})).items.length, 0);
});

test('a message that cannot be sent is tried five times and then waits for the next answer, with everything behind it', async () => {
  let down = true;
  const channel = pushing(() => down);
  const h = await waiting(PUSH, { runtime: { outbound: channel.port } });
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.work();
  assert.equal(channel.tries, 5);
  down = false;
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Which door?', key: 'message-1' });
  await pass(h, MINUTE);
  assert.equal(channel.sent.length, 0, 'nothing arrives before what was said first');
  assert.equal(((await h.tell('hello?', PUSH)).response.handoff?.messages ?? []).length, 2);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Still there?', key: 'message-2' });
  await h.work();
  assert.deepEqual(channel.sent.map(({ text }) => text), ['Still there?']);
});

test('what a job does about a case is sent at once, and a list that a stopped process left behind is put right', async () => {
  const channel = pushing();
  const h = await waiting(PUSH, { runtime: { outbound: channel.port } });
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await pass(h, 14 * MINUTE);
  await h.storage.documents.delete(SHOP, 'runtime.cases', h.id);
  h.clock.advance(MINUTE);
  await h.runtime.desk.look(SHOP, { caseId: h.id });
  assert.deepEqual(channel.sent.map(({ text }) => /back in the queue/.test(text)), [false, true]);
  assert.equal((await h.runtime.desk.list(SHOP, SARA)).items.length, 1);
  await h.storage.documents.delete(SHOP, 'runtime.cases', h.id);
  await h.runtime.desk.look(SHOP, { caseId: h.id });
  assert.equal((await h.runtime.desk.list(SHOP, SARA)).items.length, 1);
});

test('nothing goes out above the level of the conversation, nor while everything is stopped', async () => {
  const channel = pushing();
  const h = await waiting(PUSH, { runtime: { outbound: channel.port } });
  await h.tell('it is me', { sessionId: 's-2', customer: { id: 'cust-7', authLevel: 'step_up' } });
  await h.runtime.desk.take(SHOP, h.id, SARA);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Your balance is 12.', key: 'message-1' });
  await h.work();
  assert.deepEqual(channel.sent.map(({ from }) => from), ['platform']);
  await h.runtime.desk.send(SHOP, h.id, { ...SARA, text: 'Did you see it?', key: 'message-2' });
  await h.runtime.desk.end(SHOP, h.id, { ...SARA, as: 'solved' });
  await h.work();
  assert.deepEqual(channel.sent.map(({ from }) => from), ['platform', 'platform'], 'that it has ended goes out, though what was written before that waits');
  assert.match(channel.sent.at(-1)?.text ?? '', /has ended your request/);
  await pass(h, MINUTE);
  assert.equal(channel.sent.length, 2);
  const high = { sessionId: 's-2', customer: { id: 'cust-7', authLevel: 'step_up' } } as const;
  assert.deepEqual((await h.tell('hello?', high)).response.handoff?.messages.map(({ text }) => text), ['Your balance is 12.', 'Did you see it?'], 'and what waited is there for who signs in, without what was sent');
  const other = pushing();
  const still = await waiting(PUSH, { runtime: { outbound: other.port } });
  await still.runtime.desk.take(SHOP, still.id, SARA);
  await still.runtime.switches.set(SHOP, { mode: 'stopped', by: { kind: 'staff', id: 'staff-ops' }, reason: 'a test' });
  await pass(still, 5 * MINUTE);
  assert.equal(other.tries, 0);
  await still.runtime.switches.set(SHOP, { mode: 'normal', by: { kind: 'staff', id: 'staff-ops' }, reason: 'a test' });
  await pass(still, 2 * MINUTE);
  assert.equal(other.sent.length, 1, 'it goes when that is over');
});

test('what was said before at a higher level does not raise what is sent to the conversation, and a lower sign-in since lowers it', async () => {
  const at = (authLevel: 'identified' | 'authenticated' | 'step_up') => ({ ...PUSH, customer: { id: 'cust-7', authLevel } });
  const bench = async () => {
    const channel = pushing();
    const h = await caseBench({ ...ESCALATES, runtime: { outbound: channel.port } }, []);
    return { h, channel, write: async (text: string) => {
      await h.runtime.desk.send(SHOP, (await h.only()).id, { ...SARA, text, key: `key-${text.length}-message` });
      await h.work();
    } };
  };
  const before = await bench();
  await before.h.tell('where is order ab-1001?', at('step_up'));
  await before.h.tell(NOTE, at('authenticated'));
  await before.h.tell('yes', at('authenticated'));
  assert.equal((await before.h.only()).opening.level, 'step_up');
  await before.h.runtime.desk.take(SHOP, (await before.h.only()).id, SARA);
  await before.write('Your balance is 12.');
  assert.deepEqual(before.channel.sent.map(({ from }) => from), ['platform']);
  const since = await bench();
  await since.h.tell(NOTE, at('step_up'));
  await since.h.tell('yes', at('step_up'));
  await since.h.runtime.desk.take(SHOP, (await since.h.only()).id, SARA);
  await since.write('Your balance is 12.');
  assert.equal(since.channel.sent.at(-1)?.text, 'Your balance is 12.');
  await since.h.tell('and now?', at('authenticated'));
  await since.write('Your balance is still 12.');
  assert.equal(since.channel.sent.at(-1)?.text, 'Your balance is 12.');
});
