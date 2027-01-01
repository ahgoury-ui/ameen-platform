/** What the records of a ledger count as, one case at a time, and what a statement about a period is worth. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { Marks, NO_COUNT, NO_FIGURES, Recounter, count, figuresIn, periodStatement, planFor, turnInQuestion, type CountState, type Closing, type LedgerRecord } from '../src/index.js';

const JANUARY = Date.parse('2027-01-10T10:00:00.000Z');
const HOUR = 3_600_000;
const at = (time: number): string => new Date(time).toISOString();
const NONE = { alg: 'sha-256', value: '' } as LedgerRecord['hash'];

/** Records of a ledger that nobody signed: the count does not ask who wrote it. */
class Records {
  readonly all: LedgerRecord[] = [];
  now = JANUARY;
  #sequence: number;
  constructor(first = 1) {
    this.#sequence = first;
  }
  put(kind: LedgerRecord['kind'], body: JsonObject): LedgerRecord {
    const record = { ledger: 'tenant/demo-shop', sequence: this.#sequence, previous: NONE, recordedAt: at(this.now), kind, body, hash: NONE };
    this.#sequence += 1;
    this.all.push(record);
    return record;
  }
  entry(type: string, data: JsonObject): LedgerRecord {
    return this.put('entry', { type, data });
  }
  turn(requestId: string, more: JsonObject = {}): LedgerRecord {
    return this.entry('runtime.turn.completed', { requestId, status: 'answered', channel: 'web', ...more });
  }
  left(requestId: string, type = 'runtime.turn.resumed'): LedgerRecord {
    return this.entry(type, { requestId, startedAt: at(this.now) });
  }
  receipt(access: string, outcome = 'executed', stage = 'execution'): LedgerRecord {
    return this.put('receipt', { stage, outcome, action: { access } });
  }
  counted(): { state: CountState; closings: Closing[] } {
    let state = NO_COUNT;
    const marks = new Marks();
    const closings: Closing[] = [];
    for (const record of this.all) {
      const next = count(state, record, marks.all);
      marks.add(record);
      state = next.state;
      if (next.closing) closings.push(next.closing);
    }
    return { state, closings };
  }
  close(period: string, more: JsonObject = {}): LedgerRecord {
    const { state } = this.counted();
    return this.entry('metering.period.closed', { ...periodStatement(state, period), ...more });
  }
  recount(): ReturnType<Recounter['finish']> {
    const recounter = new Recounter();
    for (const record of this.all) recounter.add(record);
    return recounter.finish();
  }
}
const january = (records: Records) => figuresIn(records.counted().state, '2027-01');

test('a turn is a message the assistant did something with; what was refused or failed, and what a person answers, is none', () => {
  const records = new Records();
  for (const status of ['answered', 'needs_input', 'needs_confirmation', 'needs_step_up', 'handed_off']) records.turn(`t-${status}`, { status });
  records.turn('t-refused', { status: 'refused' });
  records.turn('t-failed', { status: 'failed' });
  records.entry('runtime.turn.refused', { requestId: 't-busy', reason: 'busy' });
  records.turn('t-person', { status: 'with_person', channel: 'whatsapp' });
  assert.deepEqual(january(records), { ...NO_FIGURES, turns: 5, messages: { web: 5, whatsapp: 1 } });
});

test('a conversation is counted where a counted turn begins one, and an entry from before channels were written has none', () => {
  const records = new Records();
  records.turn('t1', { opens: true });
  records.turn('t2');
  records.turn('t3', { opens: true, status: 'refused' });
  records.entry('runtime.turn.completed', { requestId: 't4', status: 'answered' });
  assert.deepEqual(january(records), { ...NO_FIGURES, conversations: 1, turns: 3, messages: { web: 2, not_known: 1 } });
});

test('a turn that a stopped server left is free, whatever was or is still written of it', () => {
  const records = new Records();
  records.turn('t1', { opens: true });
  records.left('t1');
  records.left('t1');
  records.turn('t1', { resumed: 1, opens: true });
  records.left('t2');
  records.turn('t2', { opens: true });
  records.turn('t3', { opens: true });
  // The server stopped before it could say that it took the turn up; the end of the turn says so.
  records.turn('t4', { resumed: 1, opens: true });
  assert.deepEqual(january(records), { ...NO_FIGURES, conversations: 1, turns: 1, messages: { web: 1 }, takenOff: 1 });
});

test('a turn whose entry was written and that then failed is free', () => {
  const records = new Records();
  records.turn('t1', { opens: true });
  records.left('t1', 'runtime.turn.failed');
  records.left('t2', 'runtime.turn.failed');
  assert.deepEqual(january(records), { ...NO_FIGURES, messages: { web: 0 }, takenOff: 1 });
  assert.deepEqual(turnInQuestion(records.left('t9')), { turnId: 't9', since: at(records.now) });
});

test('an action is counted by a signed receipt that says it was carried out, reads by themselves', () => {
  const records = new Records();
  records.receipt('write');
  records.receipt('read');
  records.receipt('read');
  records.receipt('write', 'unknown');
  records.receipt('write', 'failed');
  records.receipt('write', 'executed', 'decision');
  assert.deepEqual(january(records), { ...NO_FIGURES, actions: 1, reads: 2 });
});

test('seconds of sound are added up by what they are, and nonsense counts as nothing', () => {
  const records = new Records();
  records.entry('voice.sound.used', { what: 'heard', ms: 1500 });
  records.entry('voice.sound.used', { what: 'heard', ms: 700 });
  records.entry('voice.sound.used', { what: 'spoken', ms: 900 });
  records.entry('voice.sound.used', { what: 'spoken', ms: -5 });
  records.entry('voice.sound.used', { what: 'other', ms: 5 });
  assert.deepEqual(january(records), { ...NO_FIGURES, heardMs: 2200, spokenMs: 900 });
});

test('calls to models are taken where the last statement ended: the same calls stated twice count once', () => {
  const calls = { after: 0, through: 7, calls: 7, inputTokens: 70, outputTokens: 7, costs: { XTS: '0.07' }, unpriced: 0 };
  const records = new Records();
  records.entry('metering.models.counted', { period: '2027-01', ...calls });
  records.entry('metering.models.counted', { period: '2027-01', ...calls });
  records.entry('metering.models.counted', { period: '2027-01', ...calls, after: 5, through: 9 });
  assert.deepEqual(january(records).models, [calls]);
});

test('a period is closed by the first statement that is right; what comes later goes into the next and says so', () => {
  const records = new Records();
  records.turn('t1', { opens: true });
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.turn('t2');
  const first = records.close('2027-01');
  records.entry('metering.period.closed', first.body['data'] as JsonObject);
  records.now = Date.parse('2027-01-31T23:59:59.000Z');
  records.turn('t3');
  records.left('t1');
  const { state, closings } = records.counted();
  assert.deepEqual(closings.map(({ period, as }) => [period, as]), [['2027-01', 'closed'], ['2027-01', 'passed_over']]);
  assert.equal(closings[0]?.figures.turns, 1);
  assert.equal(state.open, '2027-02');
  assert.deepEqual(state.months, { '2027-02': { ...NO_FIGURES, conversations: -1, turns: 1, messages: { web: 1 }, late: 2, takenOff: 1 } });
  assert.equal(records.recount().ok, true);
});

test('a statement that something slipped in front of is passed over, and the next closes the period', () => {
  const records = new Records();
  records.turn('t1');
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  const { state } = records.counted();
  records.left('t1');
  records.entry('metering.period.closed', { ...periodStatement(state, '2027-01') });
  assert.equal(records.counted().state.open, '2027-01');
  assert.deepEqual([records.recount().ok, records.recount().notices.length], [true, 1], 'it was right when it was counted, and is no wrong statement');
  records.close('2027-01');
  assert.deepEqual([records.counted().state.open, records.recount().periods.map(({ figures }) => figures.turns)], ['2027-02', [0]]);
});

test('a statement that differs from the records is found by the check', () => {
  const records = new Records();
  records.turn('t1');
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.close('2027-01', { figures: { ...NO_FIGURES, turns: 2, messages: { web: 1 } } as unknown as JsonObject });
  const { ok, wrong } = records.recount();
  assert.equal(ok, false);
  assert.deepEqual(wrong.map(({ period, stated, counted }) => [period, stated.turns, counted.turns]), [['2027-01', 2, 1]]);
});

test('a statement that ends a month early and that something slipped in front of is no wrong one', () => {
  const records = new Records();
  records.turn('t1');
  const { state } = records.counted();
  records.turn('t2');
  records.entry('metering.period.closed', { ...periodStatement(state, '2027-01'), final: true });
  records.close('2027-01', { final: true });
  const { ok, periods } = records.recount();
  assert.deepEqual([ok, periods.map(({ figures }) => figures.turns)], [true, [2]]);
});

test('the time of a call is counted once, however often its entries are there, and what is missing comes with the next one', () => {
  const records = new Records();
  const talked = (call: string, from: number, ms: number) => records.entry('call.time.used', { call, from, ms });
  talked('a', 0, 20_000);
  // Another server at the same step, a little later.
  talked('a', 0, 20_500);
  talked('b', 0, 1000);
  // The first server's record of the call was the one that stayed.
  talked('a', 20_000, 30_000);
  assert.equal(january(records).callMs, 31_000);
  // The entry up to 45 s could not be written: the ledger knew 30, and this one says so.
  talked('a', 30_000, 60_000);
  assert.equal(january(records).callMs, 61_000);
  records.now += HOUR;
  // By now nobody remembers how far it was: the entry itself says it.
  talked('a', 60_000, 70_000);
  assert.equal(january(records).callMs, 71_000);
  assert.deepEqual(Object.keys(records.counted().state.calls), ['a'], 'and calls that are over are not kept');
  for (const wrong of [{ call: 1, from: 0, ms: 5 }, { call: 'c', from: 0, ms: -5 }, { call: 'c', from: 0, ms: 1.5 }, { call: 'c', from: 9000, ms: 8000 }]) records.entry('call.time.used', wrong);
  assert.equal(january(records).callMs, 71_000);
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.close('2027-01');
  assert.equal(records.recount().ok, true);
});

test('a message with which a customer only takes a request back is no turn, and one to a person is still a message', () => {
  const records = new Records();
  records.turn('t1', { aside: true });
  records.turn('t2', { aside: true, status: 'with_person' });
  assert.deepEqual(january(records), { ...NO_FIGURES, messages: { web: 1 } });
});

test('a statement that names another plan than the ledger is found as well', () => {
  const records = new Records();
  records.entry('metering.plan.set', { from: '2027-01', plan: { id: 'small', version: 1 }, over: 0 });
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.close('2027-01', { plans: [{ from: '2027-01', plan: { id: 'small', version: 2 } }] });
  assert.equal(records.recount().ok, false);
});

test('without its first records a period is taken as signed, and the one after it is counted again', () => {
  const records = new Records();
  // The plan was set in a record that is gone: the statement has it whole, and what comes later can still be charged.
  records.entry('metering.plan.set', { from: '2027-01', plan: { id: 'small', version: 1 }, over: 0 });
  records.turn('t2');
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.close('2027-01');
  records.turn('t3');
  records.now = Date.parse('2027-03-01T01:30:00.000Z');
  records.close('2027-02');
  records.all.shift();
  const { ok, periods, notices } = records.recount();
  assert.deepEqual([ok, periods.map(({ period, as, figures, set }) => [period, as, figures.turns, set?.plan?.['id']])], [true, [['2027-01', 'stated', 1, 'small'], ['2027-02', 'closed', 1, 'small']]]);
  assert.match(notices[0] ?? '', /cannot be counted again/);
});

test('a plan holds from its period on; a later decision takes the place of what it follows; a closed period keeps its own', () => {
  const records = new Records();
  const set = (from: string, id: string | null, over = records.counted().state.planAt) => records.entry('metering.plan.set', { from, plan: id === null ? null : { id, version: 1 }, over });
  const of = (period: string) => planFor(records.counted().state, period)?.plan?.['id'];
  set('2027-02', 'small');
  assert.deepEqual([of('2027-01'), of('2027-02'), of('2027-09')], [undefined, 'small', 'small']);
  set('2027-04', 'large');
  set('2027-03', 'middle');
  assert.deepEqual([of('2027-02'), of('2027-03'), of('2027-04')], ['small', 'middle', 'middle']);
  records.now = Date.parse('2027-02-01T01:30:00.000Z');
  records.close('2027-01');
  set('2027-01', 'late');
  assert.equal(of('2027-02'), 'late', 'the closed period is not touched, and the plan holds from the open one on');
  set('2027-03', null);
  assert.deepEqual([of('2027-02'), of('2027-03')], ['late', undefined]);
  set('2027-02', 'over', records.counted().state.planAt - 1);
  assert.equal(of('2027-02'), 'late', 'one that was made over an older decision does not hold');
});

test('turns are remembered as counted for two days and not for ever', () => {
  const marks = new Marks();
  const records = new Records();
  for (let n = 0; n < 5000; n += 1) {
    records.now += HOUR / 50;
    marks.add(records.turn(`t${n}`));
  }
  assert.ok(marks.all.size < 5000 && marks.all.has('t4999') && !marks.all.has('t0'));
  assert.equal(marks.reaches(at(JANUARY - 10 * HOUR)), true, 'the ledger was read from its first record');
});

/** From December to March, with everything that begins before the end of a month and is settled after it. */
function winter(): Records {
  const records = new Records();
  const on = (time: string): void => void (records.now = Date.parse(time));
  const calls = { calls: 1, inputTokens: 1, outputTokens: 1, costs: { XTS: '0.1' }, unpriced: 0 };
  on('2026-12-20T10:00:00.000Z');
  records.turn('d1', { opens: true });
  on('2027-01-01T01:00:00.000Z');
  records.entry('metering.models.counted', { period: '2026-12', after: 0, through: 7, ...calls });
  records.entry('metering.plan.set', { from: '2027-01', plan: { id: 'harbour' }, over: 0 });
  records.close('2026-12');
  on('2027-01-31T22:00:00.000Z');
  for (const id of ['long', 'left', 'j1']) records.turn(id, { opens: true });
  on('2027-01-31T23:50:00.000Z');
  records.left('slow');
  records.entry('call.time.used', { call: 'c', from: 0, ms: 60_000 });
  records.turn('j2');
  on('2027-02-01T00:05:00.000Z');
  records.turn('slow', { opens: true });
  records.entry('call.time.used', { call: 'c', from: 0, ms: 60_000 });
  records.turn('f1');
  on('2027-02-01T01:00:00.000Z');
  // Of the calls to models there were none in January.
  records.close('2027-01');
  const began = (id: string): LedgerRecord => records.entry('runtime.turn.failed', { requestId: id, startedAt: '2027-01-31T21:59:00.000Z' });
  on('2027-02-01T01:30:00.000Z');
  began('left');
  on('2027-02-10T10:00:00.000Z');
  records.turn('f2', { opens: true });
  on('2027-03-01T01:00:00.000Z');
  records.entry('metering.models.counted', { period: '2027-02', after: 7, through: 9, ...calls });
  const { state } = records.counted();
  const early = periodStatement(state, '2027-02');
  // It slipped in before the first statement was written.
  on('2027-02-28T23:59:59.000Z');
  records.turn('f3');
  on('2027-03-01T01:00:01.000Z');
  records.entry('metering.period.closed', early);
  records.close('2027-02');
  on('2027-03-20T10:00:00.000Z');
  began('long');
  records.turn('m1');
  on('2027-04-01T01:00:00.000Z');
  records.close('2027-03');
  return records;
}

test('wherever retention cuts a ledger, no statement that was right is called wrong, and each month stands with the figures it was closed with', () => {
  const { all } = winter();
  const whole = new Recounter();
  for (const record of all) whole.add(record);
  const right = whole.finish();
  assert.deepEqual([right.ok, right.periods.map(({ period, as }) => [period, as])], [true, ['2026-12', '2027-01', '2027-02', '2027-03'].map((period) => [period, 'closed'])]);
  for (let cut = 1; cut < all.length; cut += 1) {
    const recounter = new Recounter();
    for (const record of all.slice(cut)) recounter.add(record);
    const { ok, periods, wrong } = recounter.finish();
    const told = `without the first ${cut}, which ends with ${JSON.stringify(all[cut - 1]?.body).slice(0, 90)}`;
    assert.deepEqual([ok, wrong], [true, []], told);
    // Cut between what slipped in and the first of two statements, nothing is left that says which of them held: the first is told, as signed and not counted again.
    if ((all[cut - 1]?.body['data'] as JsonObject)['requestId'] === 'f3') continue;
    const left = right.periods.filter(({ sequence }) => sequence > cut);
    assert.deepEqual(periods.map(({ period, sequence, figures }) => ({ period, sequence, figures })), left.map(({ period, sequence, figures }) => ({ period, sequence, figures })), told);
  }
});

test('a month of which every record is there is still counted again after a cut, and what is wrong in it is called wrong', () => {
  const records = new Records();
  records.turn('j1');
  records.turn('j2');
  records.now = Date.parse('2027-02-01T01:00:00.000Z');
  records.close('2027-01');
  records.now = Date.parse('2027-02-10T10:00:00.000Z');
  records.turn('f1');
  records.now = Date.parse('2027-03-01T01:00:00.000Z');
  records.close('2027-02', { figures: { ...NO_FIGURES, turns: 9, messages: { web: 9 } } as unknown as JsonObject });
  records.close('2027-02');
  const recounter = new Recounter();
  for (const record of records.all.slice(1)) recounter.add(record);
  const { ok, periods, wrong } = recounter.finish();
  assert.deepEqual([ok, periods.map(({ period, as }) => [period, as]), wrong.map(({ stated, counted }) => [stated.turns, counted.turns])], [false, [['2027-01', 'stated'], ['2027-02', 'closed']], [[9, 1]]]);
});

test('a turn whose end comes in the next month, and whose being taken up went with the cut, makes no statement wrong', () => {
  const records = new Records();
  records.turn('j1');
  records.now = Date.parse('2027-01-31T23:50:00.000Z');
  records.left('slow');
  records.turn('j2');
  records.now = Date.parse('2027-02-01T00:05:00.000Z');
  records.turn('slow');
  records.now = Date.parse('2027-02-01T01:00:00.000Z');
  records.close('2027-01');
  records.now = Date.parse('2027-03-01T01:00:00.000Z');
  records.close('2027-02');
  const recounter = new Recounter();
  for (const record of records.all.slice(2)) recounter.add(record);
  const { ok, periods } = recounter.finish();
  assert.deepEqual([ok, periods.map(({ period, as, figures }) => [period, as, figures.turns])], [true, [['2027-01', 'stated', 2], ['2027-02', 'stated', 0]]]);
});
