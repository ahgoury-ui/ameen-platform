/** What a customer is given of a case while something in it waits for a stronger sign-in, or while nobody can say where it stands. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OutboundPort, TurnResponse } from '@ameen/kernel';
import { ESCALATES, SHOP, byStaff, caseBench, type CaseBench } from './cases-kit.js';
import type { HarnessOptions } from './harness.js';
import { staff } from './runs-kit.js';

const SARA = { principal: staff('staff-sara') };
const NOTE = 'order note: leave it at the door';
async function taken() {
  const h = await caseBench(ESCALATES, []);
  await h.tell(NOTE);
  await h.tell('yes');
  const all = { ...h, ...byStaff(h) };
  await all.take();
  return all;
}
const texts = ({ handoff }: Pick<TurnResponse, 'handoff'>): (string | undefined)[] => (handoff?.messages ?? []).map(({ text }) => text);
const last = (messages: readonly { readonly id: string }[]): { readonly after: string } => ({ after: messages.at(-1)?.id ?? '-' });
const WHO = { sessionId: 's-1', customer: { id: 'cust-7', authLevel: 'authenticated' }, locale: 'en' } as const;
const HIGH = { ...WHO, customer: { id: 'cust-7', authLevel: 'step_up' } } as const;

test('what became of the case is not held back behind a message that waits for a stronger sign-in, and each still arrives once', async () => {
  for (const how of ['asked', 'answered'] as const) {
    const h = await taken();
    await h.write('One.');
    await h.write('Your balance is 12.', 'step_up');
    await h.write('Two.');
    await h.end();
    const seen: string[] = [];
    let after: { readonly after?: string } = {};
    const poll = async (who: typeof WHO | typeof HIGH): Promise<string | undefined> => {
      const view = await h.runtime.messages(SHOP, { ...who, ...after });
      seen.push(...view.messages.map(({ text }) => text));
      if (view.messages.length > 0) after = last(view.messages);
      return view.signIn;
    };
    const turn = async (customer: { readonly id: string; readonly authLevel: 'authenticated' | 'step_up' }): Promise<string | undefined> => {
      const { handoff } = (await h.tell('hello?', { customer })).response;
      seen.push(...(handoff?.messages ?? []).map(({ text }) => text));
      if (handoff?.messages.length) after = last(handoff.messages);
      return handoff?.signIn;
    };
    const next = (customer: typeof WHO['customer'] | typeof HIGH['customer']) => (how === 'asked' ? poll({ ...WHO, customer } as typeof WHO) : turn(customer));
    assert.match((await next(WHO.customer)) ?? '', /An answer of a person is waiting for you/, how);
    assert.match(seen.join('|'), /^A person from [^|]*\|One\.\|The person from “Returns” has ended your request\./, how);
    assert.equal(seen.length, 3);
    assert.match((await next(WHO.customer)) ?? '', /waiting for you/, how);
    assert.match((await poll(WHO)) ?? '', /waiting for you/, how);
    assert.equal(seen.length, 3, 'nothing twice');
    assert.equal(await next(HIGH.customer), undefined);
    assert.deepEqual(seen.slice(3), ['Your balance is 12.', 'Two.'], how);
    for (const who of [HIGH, WHO, HIGH]) assert.equal(await poll(who), undefined);
    assert.equal(await turn(HIGH.customer), undefined);
    assert.equal(seen.length, 5, how);
    assert.deepEqual((await h.storage.kv.list(SHOP, 'runtime.open_cases', {})).items, [], 'and the case is no longer named');
  }
});

test('a notice that cannot be marked as given is not given past what waits, so that naming it never makes that go away', async () => {
  const h = await taken();
  await h.write('Your balance is 12.', 'step_up');
  await h.end();
  const { events } = h.storage;
  const append = events.append.bind(events);
  events.append = async () => { throw new Error('the store stopped'); };
  const view = await h.runtime.messages(SHOP, WHO);
  assert.deepEqual([view.messages.length, view.signIn !== undefined], [1, true]);
  events.append = append;
  const again = await h.runtime.messages(SHOP, { ...WHO, ...last(view.messages) });
  assert.match(again.messages[0]?.text ?? '', /has ended your request/);
  // The answer was lost on its way: who names the one before is given it again.
  assert.deepEqual((await h.runtime.messages(SHOP, { ...WHO, ...last(view.messages) })).messages, again.messages);
  // Of a case before this one, too, nothing is lost: the id of a notice says nothing of what stood before it.
  assert.deepEqual((await h.runtime.messages(SHOP, { ...HIGH, ...last(again.messages) })).messages.map(({ text }) => text), ['Your balance is 12.']);
});

test('a message of an earlier case that waits for a sign-in does not hold back that somebody took the next one', async () => {
  const h = await taken();
  await h.write('Your balance is 12.', 'step_up');
  await h.end();
  await h.tell(NOTE);
  await h.tell('yes');
  const state = (await h.all()).find(({ phase }) => phase === 'waiting') as NonNullable<Awaited<ReturnType<CaseBench['only']>>>;
  await h.cases.add(SHOP, state, { type: 'taken', data: { at: new Date(h.clock.now()).toISOString(), by: 'staff-sara', persons: ['staff-sara'], record: 1 } });
  const view = await h.runtime.messages(SHOP, WHO);
  assert.deepEqual([view.messages.map(({ text }) => /answers you from here on/.test(text)), view.signIn !== undefined], [[true], true]);
  const second = await h.cases.read(SHOP, state.id) as NonNullable<typeof state>;
  await h.cases.add(SHOP, second, { type: 'closed', data: { at: new Date(h.clock.now()).toISOString(), end: 'solved', record: 1 } });
  const named = async (): Promise<number | undefined> => ((await h.storage.kv.list(SHOP, 'runtime.open_cases', {})).items[0]?.value as { readonly unsaid?: readonly string[] } | undefined)?.unsaid?.length;
  const ended = await h.runtime.messages(SHOP, { ...WHO, ...last(view.messages) });
  assert.deepEqual([ended.messages.map(({ text }) => /has ended your request/.test(text)), await named()], [[true], 2]);
  await h.runtime.messages(SHOP, { ...WHO, ...last(ended.messages) });
  assert.equal(await named(), 1, 'the one that has nothing more to say is no longer named, and the one with the message is');
  const high = await h.runtime.messages(SHOP, { ...HIGH, ...last(ended.messages) });
  assert.deepEqual(high.messages.map(({ text }) => text), ['Your balance is 12.']);
  assert.deepEqual((await h.runtime.messages(SHOP, { ...HIGH, ...last(high.messages) })).messages, []);
  assert.equal(await named(), undefined);
});

test('an answer that could not find out where the case stands says so, and not that there is none', async () => {
  const h = await taken();
  const { kv } = h.storage;
  const get = kv.get.bind(kv);
  let reads = 0;
  // The first look is that of the turn itself, the second is for the answer.
  kv.get = (async (...args: Parameters<typeof get>) => {
    if (args[1] === 'runtime.open_cases' && (reads += 1) === 2) throw new Error('the store stopped');
    return get(...args);
  }) as typeof get;
  const { response } = await h.tell('hello?');
  assert.equal(reads, 2);
  assert.deepEqual([response.status, response.handoff], ['with_person', { state: 'unknown', messages: [], askAgainMs: 15_000 }]);
  assert.deepEqual(texts((await h.tell('hello?')).response).length, 1, 'the next answer brings what there is');
});

test('the answer of a turn that was taken up again may reach nobody, so it counts nothing past a message that waits', async () => {
  const h = await taken();
  await h.write('Your balance is 12.', 'step_up');
  await h.end();
  const append = h.storage.events.append.bind(h.storage.events);
  let stopped = false;
  h.storage.events.append = async (scope, stream, events, options) => {
    const done = await append(scope, stream, events, options);
    if (stopped || !stream.startsWith('runtime.turn.') || events[0]?.type !== 'step.done') return done;
    stopped = true;
    return new Promise<never>(() => undefined);
  };
  void h.tell('where is order ab-1001?').catch(() => undefined);
  while (!stopped) await new Promise((done) => setImmediate(done));
  h.clock.advance(200_000);
  for (const job of h.storage.jobsQueued.splice(0) as { sessionKey: string; turnId: string }[]) await h.node().resume(SHOP, job);
  assert.deepEqual((await h.only()).also, []);
  assert.match(texts((await h.tell('hello?')).response).at(-1) ?? '', /has ended your request/, 'the next answer brings it');
});

/** A case that ended with an answer for a stronger sign-in, and after it another that somebody has, of the same customer. */
async function two(tell: Parameters<Awaited<ReturnType<typeof taken>>['tell']>[1] = {}, options: HarnessOptions = {}) {
  const h = await caseBench({ ...ESCALATES, ...options }, []);
  const at = (): string => new Date(h.clock.now()).toISOString();
  const begin = async (): Promise<string> => {
    await h.tell(NOTE, tell);
    await h.tell('yes', tell);
    const { id } = (await h.all()).find(({ phase }) => phase === 'waiting') ?? { id: '' };
    await h.cases.add(SHOP, (await h.cases.read(SHOP, id))!, { type: 'taken', data: { at: at(), by: 'staff-sara', persons: ['staff-sara'], record: 1 } });
    return id;
  };
  let made = 0;
  const write = async (id: string, text: string, level: 'authenticated' | 'step_up' = 'authenticated') => void (await h.cases.add(SHOP, (await h.cases.read(SHOP, id))!, { type: 'line', data: { key: `w:${(made += 1)}`, from: 'staff', text, at: at(), level, by: 'staff-sara' } }));
  const end = async (id: string) => void (await h.cases.add(SHOP, (await h.cases.read(SHOP, id))!, { type: 'closed', data: { at: at(), end: 'solved', record: 1 } }));
  const first = await begin();
  await write(first, 'Your balance is 12.', 'step_up');
  await write(first, 'Anything else?');
  await end(first);
  const second = await begin();
  await write(second, 'Which door?');
  return { h, first, second, write, end };
}
const people = (messages: readonly { readonly from: string; readonly text: string }[] = []): string[] => messages.filter(({ from }) => from === 'person').map(({ text }) => text);

test('a message of an earlier case that waits for a sign-in holds back nothing a person writes in the next one, and still comes once', async () => {
  const { h, first, second, write, end } = await two();
  const jobs = h.storage.caseJobs.length;
  const low = await h.runtime.messages(SHOP, WHO);
  const marked = (await h.cases.read(SHOP, second))?.sequence;
  assert.deepEqual([low.state, people(low.messages), low.signIn !== undefined], ['taken', ['Which door?'], true]);
  // The answer was lost: it is there again, for who names nothing and for who names the one before.
  assert.deepEqual((await h.runtime.messages(SHOP, WHO)).messages, low.messages);
  assert.deepEqual((await h.runtime.messages(SHOP, { ...WHO, after: low.messages.at(-2)?.id ?? '' })).messages, low.messages.slice(-1));
  const { sequence } = (await h.cases.read(SHOP, second))!;
  assert.deepEqual((await h.runtime.messages(SHOP, { ...WHO, after: low.messages.at(-2)?.id ?? '' })).messages, low.messages.slice(-1));
  assert.deepEqual([(await h.cases.read(SHOP, second))?.sequence, sequence - (marked ?? 0) <= 1, h.storage.caseJobs.length], [sequence, true, jobs], 'asking again writes nothing, and a mark is no news for a list');
  await write(second, 'And when?');
  const next = await h.runtime.messages(SHOP, { ...WHO, ...last(low.messages) });
  assert.deepEqual(people(next.messages), ['And when?']);
  // Signed in as they did, naming a message of the second case: what waited of the first comes now, after it, and in its own order.
  const high = await h.runtime.messages(SHOP, { ...HIGH, ...last(next.messages) });
  assert.deepEqual([high.messages.map(({ text }) => text), high.signIn], [['Your balance is 12.', 'Anything else?'], undefined]);
  assert.deepEqual((await h.runtime.messages(SHOP, { ...HIGH, ...last(next.messages) })).messages, high.messages, 'that answer was lost too');
  await write(second, 'Still there?');
  const then = await h.runtime.messages(SHOP, { ...HIGH, ...last(high.messages) });
  assert.deepEqual(then.messages.map(({ text }) => text), ['Still there?'], 'nothing twice');
  assert.equal((await h.runtime.desk.get(SHOP, second, SARA)).behindSignIn, false);
  await end(second);
  assert.match(texts({ handoff: await h.runtime.messages(SHOP, { ...HIGH, ...last(then.messages) }) }).join(), /^The person from [^|]* has ended your request/);
  assert.equal((await h.cases.read(SHOP, first))?.fetched, (await h.cases.read(SHOP, first))?.said.at(-1)?.sequence);
});

test('the same with the answers of turns, in two conversations of which one is signed in for it', async () => {
  const { h, second, write } = await two();
  const turn = async (customer: { readonly id: string; readonly authLevel: 'authenticated' | 'step_up' }, sessionId: string) => (await h.tell('hello?', { customer, sessionId })).response.handoff;
  const low = await turn(WHO.customer, 's-1');
  assert.deepEqual([people(low?.messages), low?.signIn !== undefined], [['Which door?'], true]);
  await write(second, 'And when?');
  assert.deepEqual(people((await turn(WHO.customer, 's-1'))?.messages), ['And when?']);
  const high = await turn(HIGH.customer, 's-2');
  assert.deepEqual([people(high?.messages), high?.signIn], [['Your balance is 12.', 'Anything else?'], undefined]);
  assert.deepEqual([people((await turn(WHO.customer, 's-1'))?.messages), people((await turn(HIGH.customer, 's-2'))?.messages)], [[], []]);
});

test('what cannot be marked as having gone past a message of another case waits, and is lost to nobody', async () => {
  const { h } = await two();
  const { events } = h.storage;
  const append = events.append.bind(events);
  events.append = async () => { throw new Error('the store stopped'); };
  assert.deepEqual(people((await h.runtime.messages(SHOP, WHO)).messages), []);
  events.append = append;
  assert.deepEqual(people((await h.runtime.messages(SHOP, WHO)).messages), ['Which door?']);
});

test('a notice whose answer was lost is given again, also to who names nothing', async () => {
  const h = await taken();
  await h.write('Your balance is 12.', 'step_up');
  await h.end();
  const first = await h.runtime.messages(SHOP, WHO);
  assert.match(first.messages.at(-1)?.text ?? '', /has ended your request/);
  assert.deepEqual((await h.runtime.messages(SHOP, WHO)).messages, first.messages);
  assert.deepEqual((await h.runtime.messages(SHOP, { ...WHO, ...last(first.messages) })).messages, []);
});

test('on a channel that sends by itself, a message of the next case goes out, and naming it does not make the one of the first go away', async () => {
  const sent: { readonly id: string; readonly text: string }[] = [];
  const outbound: OutboundPort = { canSend: () => true, send: async (_scope, _to, message) => void sent.push(message) };
  const { h } = await two({ channel: { kind: 'push', address: 'device-1' } }, { runtime: { outbound } });
  h.clock.advance(60_000);
  await h.work();
  assert.equal(sent.at(-1)?.text, 'Which door?');
  assert.equal(sent.some(({ text }) => /balance|Anything/.test(text)), false);
  const high = await h.runtime.messages(SHOP, { ...HIGH, ...last(sent) });
  assert.deepEqual(high.messages.map(({ text }) => text), ['Your balance is 12.', 'Anything else?']);
});

test('of two windows of one conversation each is given what stands behind the message it names, whoever was first', async () => {
  const { h, second, write } = await two();
  const both = await h.runtime.messages(SHOP, WHO);
  await write(second, 'And when?');
  const one = await h.runtime.messages(SHOP, { ...WHO, ...last(both.messages) });
  await h.runtime.messages(SHOP, { ...WHO, ...last(one.messages) });
  assert.deepEqual(people((await h.runtime.messages(SHOP, { ...WHO, ...last(both.messages) })).messages), ['And when?']);
});
