/** Where cases are kept: one owner of each change, one open case for a customer, and nothing that an erasure or the time does not reach. Decision 0123. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantScope, type ErasurePort } from '@ameen/kernel';
import { dueOf } from '../src/cases/fold.js';
import { casesTarget, withCases } from '../src/cases/personal.js';
import { CASES, CaseMoved, CaseStore, CasesFull, OPEN_CASES, PERSON_CASES, caseStream } from '../src/cases/store.js';
import type { CaseState, Line, Opening } from '../src/cases/types.js';
import { START, memoryStorage } from './harness.js';

const SHOP = tenantScope('demo-shop');
const HOTEL = tenantScope('demo-hotel');
const DAY = 86_400_000;
const WORDS = 'My parcel went to Secretstreet';

function bench(erasures?: ErasurePort) {
  const time = { now: START };
  const storage = memoryStorage(() => time.now);
  const node = (): CaseStore => new CaseStore({ ...storage, crypto: cryptoRegistry, now: () => time.now, ...(erasures ? { erasures } : {}) });
  const cases = node();
  const at = (): string => new Date(time.now).toISOString();
  const line = (key: string, from: Line['from'], text: string): Line => ({ key, from, text, at: at(), level: 'authenticated' });
  const opening = (id: string, changes: Partial<Opening> = {}): Opening => {
    const { customerId } = { customerId: 'cust-7', ...changes };
    return {
      id, key: cases.keyOf(SHOP, customerId, 'ses_one'), queue: 'service', title: { en: 'Service' }, reason: { why: 'asked', at: at(), turn: 'turn_1' }, customerId: 'cust-7', persons: ['cust-7'], session: 'ses_one', level: 'authenticated', locale: 'en',
      times: { waitMs: 3 * DAY, answerMs: 900_000 }, lines: [line('t:1', 'customer', WORDS)], record: 1, ...changes,
    };
  };
  /** Somebody nobody knows, in a conversation of this name. */
  const stranger = (id: string, session: string): Opening => {
    const { customerId: _none, ...rest } = opening(id);
    return { ...rest, key: cases.keyOf(SHOP, undefined, session), persons: [], session, level: 'anonymous' };
  };
  const taken = (by: string) => ({ type: 'taken' as const, data: { at: at(), by, persons: [by], record: 2 } });
  const closed = () => ({ type: 'closed' as const, data: { at: at(), end: 'solved' as const, record: 3 } });
  const count = async (namespace: string): Promise<number> => (await storage.kv.list(SHOP, namespace)).items.length;
  return { time, storage, node, cases, opening, stranger, line, taken, closed, count };
}
const seen = async (cases: CaseStore, id = 'case_1'): Promise<CaseState> => (await cases.read(SHOP, id)) as CaseState;

test('of two nodes that take a case at once one gets it, and the other is told', async () => {
  const { cases, node, opening, taken, storage } = bench();
  const { state } = await cases.open(SHOP, opening('case_1'));
  const tries = await Promise.allSettled([node().add(SHOP, state, taken('staff-a')), node().add(SHOP, state, taken('staff-b'))]);
  assert.deepEqual(tries.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.ok((tries.find(({ status }) => status === 'rejected') as PromiseRejectedResult).reason instanceof CaseMoved);
  const now = await seen(cases);
  assert.deepEqual([now.phase, now.sequence], ['taken', 2]);
  const row = (await storage.documents.get(SHOP, CASES, 'case_1'))?.value as any;
  assert.deepEqual([row.state, row.holder.id, row.sequence], ['taken', now.holder?.id, 2]);
});

test('a message of the customer does not fall behind the end of a case', async () => {
  const { cases, opening, line, closed } = bench();
  const { state } = await cases.open(SHOP, opening('case_1'));
  await cases.add(SHOP, state, closed());
  await assert.rejects(cases.add(SHOP, state, { type: 'line', data: line('t:2', 'customer', 'Hello?') }), CaseMoved);
  assert.equal((await seen(cases)).lines.length, 1);
});

test('a customer has one open case, whoever asks at the same time, and a new one once that has ended', async () => {
  const { cases, node, opening, closed, storage } = bench();
  const both = await Promise.all([node().open(SHOP, opening('case_1')), node().open(SHOP, opening('case_2'))]);
  assert.equal(new Set(both.map(({ state }) => state.id)).size, 1);
  assert.deepEqual(both.map(({ how }) => how).sort(), ['opened', 'there']);
  assert.equal((await cases.rows(SHOP, {})).rows.length, 1);
  assert.equal((await cases.allOf(SHOP, 'cust-7')).length, 1, 'the other one is taken back');
  await cases.add(SHOP, both[0].state, closed());
  assert.equal((await cases.open(SHOP, opening('case_3'))).how, 'opened');
  // The same turn that is taken up again finds the case it opened, open or ended, and opens no second one.
  assert.equal((await cases.open(SHOP, opening('case_3'))).state.id, 'case_3');
  assert.equal((await cases.open(SHOP, opening(both[0].state.id))).state.phase, 'closed');
  const { open, ended } = await cases.of(SHOP, opening('x').key);
  assert.deepEqual([open?.id, ended.map(({ id }) => id)], ['case_3', [both[0].state.id]]);
  assert.equal(storage.dump().includes('cust-8'), false);
});

test('whichever write of a change fails, the job that was queued before it puts everything right', async () => {
  const steps = [
    (b: ReturnType<typeof bench>) => b.cases.open(SHOP, b.opening('case_1')),
    async (b: ReturnType<typeof bench>) => b.cases.add(SHOP, await seen(b.cases), b.taken('staff-a')),
    async (b: ReturnType<typeof bench>) => b.cases.add(SHOP, await seen(b.cases), b.closed()),
  ];
  for (const how of ['down', 'after'] as const) for (const [index, step] of steps.entries()) {
    for (let at = 1; ; at += 1) {
      const b = bench();
      b.storage.countNotes = true;
      for (const before of steps.slice(0, index)) await before(b);
      // What the steps before queued is done: only what this one queues counts for it.
      b.storage.caseJobs.splice(0);
      const was = (await b.cases.read(SHOP, 'case_1'))?.sequence ?? 0;
      [b.storage.failAt, b.storage.failHow] = [b.storage.writes + at, how];
      const failed = await step(b).then(() => false, () => true);
      const reached = how === 'down' ? b.storage.writes >= (b.storage.failAt ?? Infinity) : b.storage.failAt === undefined;
      b.storage.failAt = undefined;
      if (!reached) {
        assert.ok(at > 4, `${index}: ${at}`);
        break;
      }
      const jobs = b.storage.caseJobs.splice(0);
      const state = await b.cases.read(SHOP, 'case_1');
      if (state && state.sequence > was) {
        assert.ok(jobs.some((job) => job.at === START + 15_000), `${index}/${at} ${how}: nothing would put the case right`);
        assert.ok(jobs.some((job) => job.at === dueOf(state)?.at), `${index}/${at} ${how}: nothing would look at the case when its time comes`);
      }
      for (const { payload } of jobs) await b.cases.settle(SHOP, String(payload['caseId']));
      const row = (await b.cases.rows(SHOP, {})).rows[0];
      assert.deepEqual([row?.state, row?.sequence], [state?.phase, state?.sequence], `${index}/${at} ${how} ${failed}`);
      const { value } = await b.cases.pointer(SHOP, b.opening('x').key);
      assert.equal(value.open, state === undefined || state.phase === 'closed' ? undefined : 'case_1', `${index}/${at} ${how}`);
      if (state) assert.equal((await b.cases.allOf(SHOP, 'cust-7')).length, 1);
    }
  }
});

test('an older state is never written over a newer one in the document that finds the case', async () => {
  const { cases, opening, taken, storage } = bench();
  const { state } = await cases.open(SHOP, opening('case_1'));
  await cases.add(SHOP, state, taken('staff-a'));
  await cases.project(SHOP, state);
  assert.equal((await storage.documents.get(SHOP, CASES, 'case_1'))?.value['state'], 'taken');
});

test('a case is given out and erased with its person, whatever its state, and nobody else’s is', async () => {
  for (const phase of ['waiting', 'taken', 'closed', 'emptied'] as const) {
    const { cases, opening, taken, closed, line, storage, count } = bench();
    const source = withCases({ name: 'conversations', collect: async () => [], erase: async () => 0 }, cases);
    let { state } = await cases.open(SHOP, opening('case_1'));
    await cases.open(SHOP, { ...opening('case_2', { customerId: 'cust-8' }) });
    await cases.open(HOTEL, { ...opening('case_1'), key: cases.keyOf(HOTEL, 'cust-7', '') });
    if (phase !== 'waiting') state = await cases.add(SHOP, state, taken('staff-sara'), { type: 'note', data: { text: 'Looked at it.', at: 'now', by: 'staff-sara' } }, { type: 'line', data: { ...line('k', 'staff', 'We are on it.'), by: 'staff-sara' } });
    if (phase === 'closed' || phase === 'emptied') state = await cases.add(SHOP, state, closed());
    if (phase === 'emptied') await cases.empty(SHOP, state);
    const [given, ...more] = await source.collect(SHOP, 'cust-7') as any[];
    assert.deepEqual([given.kind, given.state, more.length], ['case', phase === 'emptied' ? 'closed' : phase, 0]);
    assert.equal(JSON.stringify(given).includes(WORDS), phase !== 'emptied');
    assert.equal(JSON.stringify(given).includes('Looked at it.'), phase === 'taken' || phase === 'closed');
    assert.equal(JSON.stringify(given).includes('staff-sara'), false);
    assert.equal(await source.erase?.(SHOP, 'cust-7'), 1);
    assert.deepEqual(await source.collect(SHOP, 'cust-7'), []);
    // Whoever has it finds that it is gone, and a job that comes later leaves nothing behind.
    await assert.rejects(cases.add(SHOP, state, { type: 'still', data: { at: 'now' } }), CaseMoved);
    await cases.project(SHOP, state);
    assert.equal(await cases.settle(SHOP, 'case_1'), undefined);
    assert.deepEqual([(await storage.events.read(SHOP, caseStream('case_1'))).length, await storage.documents.get(SHOP, CASES, 'case_1'), await count(PERSON_CASES), await count(OPEN_CASES)], [0, undefined, 1, 1], phase);
    assert.equal((await cases.allOf(SHOP, 'cust-8')).length + (await cases.allOf(HOTEL, 'cust-7')).length, 2);
  }
});

test('a case that is opened while its person is erased is taken back, at whatever moment', async () => {
  let erased = false;
  const conflict = (): never => { throw new PlatformError(ErrorCodes.CONFLICT); };
  const { cases, opening, storage, count } = bench({ stamp: async () => 'one', holds: async () => (erased ? conflict() : undefined) });
  for (let at = 1; ; at += 1) {
    erased = false;
    let [seenWrites, done] = [0, false];
    const { documents, kv, events } = storage;
    const between = async (): Promise<void> => {
      if (done || (seenWrites += 1) !== at) return;
      done = true;
      erased = true;
      await cases.erase(SHOP, 'cust-7');
    };
    const around = <T extends object>(part: T): T => new Proxy(part, { get: (whole, name) => (typeof (whole as any)[name] === 'function' ? async (...args: unknown[]) => (await between(), (whole as any)[name](...args)) : (whole as any)[name]) });
    const busy = new CaseStore({ kv: around(kv), events: around(events), documents: around(documents), jobs: storage.jobs, crypto: cryptoRegistry, now: () => START, erasures: { stamp: async () => 'one', holds: async () => (erased ? conflict() : undefined) } });
    await busy.open(SHOP, opening(`case_e${at}`, { stamp: 'one' })).catch(() => undefined);
    if (!done) {
      assert.ok(at > 8, String(at));
      break;
    }
    for (const { payload } of storage.caseJobs.splice(0)) await busy.settle(SHOP, String(payload['caseId']));
    assert.equal(storage.dump().includes('Secretstreet'), false, `before call ${at}`);
    assert.deepEqual([(await cases.rows(SHOP, {})).rows.length, await count(PERSON_CASES), await count(OPEN_CASES)], [0, 0, 0], `before call ${at}`);
  }
});

test('a case is gone from the moment its erasure closed it, also before its events are removed, and whatever comes in between adds nothing', async () => {
  for (const stops of [false, true]) {
    const { cases, node, opening, line, storage, count } = bench();
    await cases.open(SHOP, opening('case_1'));
    let between: CaseState | undefined;
    const events = new Proxy(storage.events, { get: (whole, name) => name !== 'trim' ? (whole as any)[name] : async (...args: Parameters<typeof whole.trim>) => {
      between = await node().read(SHOP, 'case_1');
      if (between) await node().add(SHOP, between, { type: 'line', data: line('t:2', 'customer', WORDS) });
      if (stops) throw new Error('stopped');
      return whole.trim(...args);
    } });
    const erasing = new CaseStore({ ...storage, events, crypto: cryptoRegistry, now: () => START }).erase(SHOP, 'cust-7');
    if (!stops) await erasing;
    else {
      await assert.rejects(erasing, /stopped/);
      // The job of the case removes what is left, before anybody asks for the erasure again.
      assert.equal(await cases.settle(SHOP, 'case_1'), undefined);
      assert.equal(storage.dump().includes('Secretstreet'), false);
      await cases.erase(SHOP, 'cust-7');
    }
    assert.equal(between, undefined);
    assert.equal(storage.dump().includes('Secretstreet'), false);
    assert.deepEqual([(await storage.events.read(SHOP, caseStream('case_1'))).length, (await cases.rows(SHOP, {})).rows.length, await count(PERSON_CASES), await count(OPEN_CASES)], [0, 0, 0, 0]);
  }
});

test('strangers cannot take all places, and there is an end to the places', async () => {
  const { cases, opening, stranger, storage } = bench();
  for (let index = 0; index < 100; index += 1) await storage.kv.set(SHOP, OPEN_CASES, `s.ses_${index}`, { open: `case_s${index}` });
  await assert.rejects(cases.open(SHOP, stranger('case_1', 'ses_new')), CasesFull);
  assert.equal(storage.dump().includes('Secretstreet'), false, 'nothing is kept of what found no place');
  assert.equal((await cases.open(SHOP, opening('case_2'))).how, 'opened');
  for (let index = 0; index < 399; index += 1) await storage.kv.set(SHOP, OPEN_CASES, `p.${index}`, { open: `case_p${index}` });
  await assert.rejects(cases.open(SHOP, opening('case_3', { customerId: 'cust-8' })), CasesFull);
  // One that only has something left to say takes no place.
  await storage.kv.set(SHOP, OPEN_CASES, 'p.0', { unsaid: ['case_p0'] });
  assert.equal((await cases.open(SHOP, opening('case_3', { customerId: 'cust-8' }))).how, 'opened');
});

test('the text goes 90 days after the end, after a day for somebody nobody knows, and the rest when retention says so', async () => {
  const { cases, opening, stranger, closed, time, storage, count } = bench();
  const [mine, other] = [await cases.open(SHOP, opening('case_1')), await cases.open(SHOP, stranger('case_2', 'ses_two'))];
  const ends = [await cases.add(SHOP, mine.state, closed()), await cases.add(SHOP, other.state, closed())] as const;
  assert.deepEqual(ends.map((state) => [dueOf(state)?.what, (dueOf(state)?.at ?? 0) - START]), [['emptied', 90 * DAY], ['emptied', DAY]]);
  for (const state of ends) await cases.empty(SHOP, state);
  assert.equal(storage.dump().includes('Secretstreet'), false);
  assert.deepEqual((await cases.rows(SHOP, {})).rows.map(({ state, end, lines }) => [state, end, lines]), [['closed', 'solved', 1], ['closed', 'solved', 1]]);
  assert.equal(dueOf(await seen(cases)), undefined);
  assert.equal(await count(OPEN_CASES), 0, 'and nothing of it is left to be said');
  time.now += DAY;
  const late = await cases.open(SHOP, opening('case_3'));
  await cases.add(SHOP, late.state, closed());
  const open = await cases.open(SHOP, opening('case_4', { customerId: 'cust-8' }));
  const target = casesTarget(cases);
  assert.equal(target.name, 'cases');
  assert.equal(await target.purge(SHOP, new Date(START + 1).toISOString()), 2);
  assert.deepEqual((await cases.rows(SHOP, {})).rows.map(({ id }) => id).sort(), ['case_3', 'case_4']);
  assert.deepEqual([await count(PERSON_CASES), (await seen(cases, open.state.id)).phase], [2, 'waiting']);
  assert.equal(await target.purge(SHOP, new Date(START + 2 * DAY).toISOString()), 1, 'and it can be sooner than the 90 days');
  assert.equal(await cases.read(SHOP, 'case_3'), undefined);
  await assert.rejects(target.purge(SHOP, 'yesterday'), { code: 'validation_failed' });
});
