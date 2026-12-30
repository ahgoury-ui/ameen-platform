/** Two rule sets over the past: what is said to be the same or different is what the engine itself decides, and nothing is said that cannot be known. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PolicyRequest } from '@ameen/kernel';
import type { PastRequest } from '../src/effect/past.js';
import type { Verdict } from '../src/effect/trial.js';
import type { Condition, Limit, Rule, RuleSet } from '../src/rules/types.js';
import { ALWAYS, asked, past, rules, tried } from './effect-kit.js';
import { DAY, HOUR, MINUTE, START, activateFirst, fixture } from './fakes.js';

const allow: Rule = { id: 'allow', when: ALWAYS, effect: 'allow' };
const over = (value: string, effect: Rule['effect'] = 'deny', id = 'much'): Rule => ({ id, when: { field: 'amount.value', op: 'gt', value }, effect });
const told = (verdicts: readonly Verdict[]): string[] => verdicts.map((one) => (one.told === 'different' ? `${one.before.effect}>${one.after.effect}` : one.told === 'unknown' ? `?${one.because}` : one.told));

test('a request whose answer changes is named with both answers and the rules behind them; the others are the same', async () => {
  const history = await Promise.all(['50', '150', '500'].map((total, index) => past(asked({ total }, START + index), index)));
  const verdicts = await tried(rules([allow, over('200')]), rules([allow, over('100', 'escalate')]), history);
  assert.deepEqual(told(verdicts), ['same', 'allow>escalate', 'deny>escalate']);
  assert.deepEqual(verdicts[1], { told: 'different', before: { effect: 'allow', by: ['allow'] }, after: { effect: 'escalate', by: ['much'] } });
});

test('a second person, another level and another queue are another answer; another wording and another time to answer are none', async () => {
  const history = [await past(asked({ total: '1' }, START))];
  const confirm = (more: Partial<Rule>): RuleSet => rules([{ id: 'r', when: ALWAYS, effect: 'confirm', ...more }]);
  assert.deepEqual(told(await tried(confirm({}), confirm({ confirmation: { dualControl: true } }), history)), ['confirm>confirm']);
  assert.deepEqual(told(await tried(confirm({}), confirm({ confirmation: { expiresInMs: 60_000 }, reason: { code: 'other' } }), history)), ['same']);
  const queue = (name: string): RuleSet => rules([{ id: 'r', when: ALWAYS, effect: 'escalate', queue: name }]);
  assert.deepEqual(told(await tried(queue('a'), queue('b'), history)), ['escalate>escalate']);
});

test('what was not kept is not guessed: a rule that reads it says so and names it, and one that does not need it is certain', async () => {
  const history = [await past(asked({ total: '50', note: 'call me', born: '2001-01-01' }, START))];
  const onNote = (more: readonly Condition[] = []): Rule => ({ id: 'note', when: { all: [{ field: 'args.note', op: 'contains', value: 'call' }, ...more] }, effect: 'deny' });
  const [verdict] = await tried(rules([allow]), rules([allow, onNote()]), history);
  assert.deepEqual(verdict, { told: 'unknown', because: 'argument', fields: ['args.note'] });
  assert.deepEqual(told(await tried(rules([allow]), rules([allow, onNote([{ field: 'amount.value', op: 'gt', value: '100' }])]), history)), ['same'], 'the other half of the condition is false');
  assert.deepEqual(told(await tried(rules([allow]), rules([allow, { id: 'n', when: { field: 'args.note', op: 'exists', value: true }, effect: 'deny' }]), history)), ['allow>deny'], 'that there was one is known');
  assert.deepEqual(told(await tried(rules([allow]), rules([allow, { id: 'n', when: { field: 'args.born', op: 'eq', value: '2001-01-01' }, effect: 'deny' }]), history)), ['?argument']);
});

test('a rule about a text that is in both rule sets hides nothing of what else changes', async () => {
  const history = await Promise.all(['50', '150'].map((total, index) => past(asked({ total, note: 'x' }, START + index), index)));
  const onNote: Rule = { id: 'note', when: { field: 'args.note', op: 'contains', value: 'call' }, effect: 'confirm' };
  assert.deepEqual(told(await tried(rules([allow, onNote]), rules([allow, onNote, over('1000')]), history)), ['same', 'same']);
  // Whether it was asked about or let through before is not known, so what it changes from is not either.
  assert.deepEqual(told(await tried(rules([allow, onNote]), rules([allow, onNote, over('100')]), history)), ['same', '?argument']);
});

test('a person is recognised by the digest that was kept, and a part of their number is not', async () => {
  const history = [await past(asked({ total: '1' }, START)), await past(asked({ total: '1' }, START, { customer: { id: 'cust-8', authLevel: 'authenticated' } }), 1)];
  const about = (when: Condition): RuleSet => rules([allow, { id: 'p', when, effect: 'deny' }]);
  assert.deepEqual(told(await tried(rules([allow]), about({ field: 'customer.id', op: 'in', value: ['cust-7', 'cust-9'] }), history)), ['allow>deny', 'same']);
  assert.deepEqual(told(await tried(rules([allow]), about({ field: 'session.id', op: 'eq', value: 'sess-1' }), history)), ['allow>deny', 'allow>deny']);
  assert.deepEqual(told(await tried(rules([allow]), about({ field: 'customer.id', op: 'starts_with', value: 'cust' }), history)), ['?argument', '?argument']);
  assert.equal(JSON.stringify(history).includes('cust-7'), false);
});

test('a request without facts cannot be told, also where every rule set would say the same', async () => {
  const history = [await past(asked({ total: '1' }, START), 0, false)];
  assert.deepEqual(await tried(rules([allow]), rules([allow]), history), [{ told: 'unknown', because: 'facts', fields: [] }]);
});

const perDay = (maxCount: number, more: Partial<Limit> = {}): Limit => ({ id: 'often', kind: 'velocity', actions: ['*'], per: 'customer', windowSeconds: DAY / 1000, maxCount, ...more }) as Limit;

test('a velocity limit is counted again in order, for each rule set by itself', async () => {
  const history = await Promise.all([0, 1, 2, 3, 30].map((hours, index) => past(asked({ total: '10' }, START + hours * HOUR), index)));
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], { limits: [perDay(2)] }), history)), ['same', 'same', 'allow>deny', 'allow>deny', 'same']);
  // A request the new rules refuse takes no place under them: the ones after it find room.
  const first: Rule = { id: 'first', when: { field: 'args.items', op: 'eq', value: 1 }, effect: 'deny' };
  const three = await Promise.all([1, 2, 3].map((items) => past(asked({ total: '10', items }, START + items * MINUTE), items)));
  assert.deepEqual(told(await tried(rules([allow], { limits: [perDay(2)] }), rules([allow, first], { limits: [perDay(2)] }), three)), ['allow>deny', 'same', 'deny>allow']);
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], { limits: [perDay(9, { maxTotal: '25' } as Partial<Limit>)] }), three)), ['same', 'same', 'allow>deny']);
});

test('a limit whose use is not known is said to be unknown, unless what is known already stops the request', async () => {
  const [limits, more] = [{ limits: [perDay(2)] }, { limits: [perDay(3)] }];
  const lost = [await past(asked({ total: '10' }, START), 0, false), ...await Promise.all([1, 2, 3, 4].map((hours) => past(asked({ total: '10' }, START + hours * HOUR), hours)))];
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], limits), lost)), ['?facts', 'same', '?limit', '?limit', '?limit']);
  // Two are known to have taken their places: whatever became of the third, the fourth finds none.
  const third = await Promise.all([0, 1, 2, 3].map((hours) => past(asked({ total: '10' }, START + hours * HOUR), hours, hours !== 2)));
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], limits), third)), ['same', 'same', '?facts', 'allow>deny']);
  // Before the first record that was read there may have been any number.
  const known = lost.slice(1);
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], limits), known, START)), ['?limit', '?limit', '?limit', '?limit']);
  assert.deepEqual(told(await tried(rules([allow]), rules([allow], limits), known, START - 2 * DAY)), ['same', 'same', 'allow>deny', 'allow>deny']);
  // The same limit on both sides, and what nobody knows of it is the same on both.
  assert.deepEqual(told(await tried(rules([allow], more), rules([{ ...allow, id: 'renamed' }], more), known, START)), ['same', 'same', 'same', 'same']);
});

/** Numbers by chance that are the same each time. */
function chance(seed: number): (below: number) => number {
  let state = seed * 7919 + 17;
  return (below) => (((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % below);
}
const pick = <T>(roll: (below: number) => number, from: readonly T[]): T => from[roll(from.length)] as T;

const CONDITIONS: readonly Condition[] = [
  ALWAYS, { field: 'amount.value', op: 'gt', value: '40' }, { field: 'amount.value', op: 'lte', value: '20' }, { field: 'args.why', op: 'eq', value: 'late' }, { field: 'args.items', op: 'between', value: [2, 4] },
  { field: 'args.note', op: 'contains', value: 'call' }, { field: 'args.note', op: 'exists', value: false }, { not: { field: 'args.note', op: 'eq', value: 'call me' } }, { field: 'args.born', op: 'neq', value: '1999-01-01' },
  { field: 'customer.id', op: 'in', value: ['cust-1', 'cust-9'] }, { field: 'customer.id', op: 'ends_with', value: '2' }, { field: 'customer.authLevel', op: 'lt', value: 'authenticated' }, { field: 'time.hour', op: 'gte', value: 12 },
  { any: [{ field: 'args.note', op: 'starts_with', value: 'x' }, { field: 'args.why', op: 'eq', value: 'broken' }] }, { all: [{ field: 'args.note', op: 'ends_with', value: 'me' }, { field: 'args.items', op: 'gt', value: 2 }] },
];

function rulesByChance(roll: (below: number) => number): Rule[] {
  const many = 1 + roll(5);
  return Array.from({ length: many }, (_, index): Rule => {
    const effect = pick(roll, ['allow', 'allow', 'confirm', 'step_up', 'escalate', 'deny'] as const);
    return { id: `r${index}`, when: pick(roll, CONDITIONS), effect, ...(effect === 'confirm' && roll(3) === 0 ? { confirmation: { dualControl: true } } : {}), ...(effect === 'step_up' && roll(2) === 0 ? { requiredAuthLevel: 'authenticated' as const } : {}), ...(effect === 'escalate' && roll(2) === 0 ? { queue: pick(roll, ['a', 'b']) } : {}) };
  });
}

function limitsByChance(roll: (below: number) => number): Limit[] {
  return Array.from({ length: roll(3) }, (_, index): Limit => {
    const effect = roll(2) === 0 ? { effect: 'escalate' as const } : {};
    if (roll(4) === 0) return { id: `l${index}`, kind: 'ceiling', actions: ['*'], max: '45', ...effect };
    return { id: `l${index}`, kind: 'velocity', actions: ['orders.*'], per: pick(roll, ['customer', 'session', 'tenant'] as const), windowSeconds: pick(roll, [2, 6, 24]) * 3600, maxCount: 1 + roll(4), ...(roll(2) === 0 ? { maxTotal: '90' } : {}), ...effect };
  });
}

function requestByChance(roll: (below: number) => number, at: number): PolicyRequest {
  const args = { total: pick(roll, ['10', '30', '50']), ...(roll(2) ? { items: roll(6) } : {}), ...(roll(2) ? { why: pick(roll, ['late', 'broken']) } : {}), ...(roll(2) ? { note: pick(roll, ['call me', 'x', '']) } : {}), ...(roll(3) ? {} : { born: pick(roll, ['1999-01-01', '2005-01-01']) }) };
  const who = roll(8) === 0 ? {} : { id: `cust-${1 + roll(3)}` };
  return asked(args, at, { customer: { ...who, authLevel: pick(roll, ['identified', 'authenticated', 'step_up'] as const) }, sessionId: `sess-${roll(3)}` });
}

/** What the engine itself decides under one rule set, over the whole requests and with counters of its own. */
async function decided(content: RuleSet, requests: readonly PolicyRequest[]): Promise<string[]> {
  const f = fixture();
  await activateFirst(f, content);
  const answers: string[] = [];
  for (const one of requests) {
    f.clock.set(Date.parse(one.at));
    const decision = await f.engine.decide(f.shop, one);
    answers.push(JSON.stringify([decision.effect, decision.effect === 'confirm' && decision.confirmation.dualControl === true, decision.effect === 'step_up' ? decision.requiredAuthLevel : null, decision.effect === 'escalate' ? (decision.queue ?? null) : null]));
  }
  return answers;
}
const shown = ({ effect, secondPerson, level, queue }: Extract<Verdict, { told: 'different' }>['after']): string => JSON.stringify([effect, secondPerson ?? false, level ?? null, queue ?? null]);

test('over rules, limits and requests by chance, whatever is told is what the engine decides on the whole request', async (t) => {
  const seen = { same: 0, different: 0, unknown: 0 };
  for (let seed = 1; seed <= 150; seed += 1) {
    const roll = chance(seed);
    const before = rules(rulesByChance(roll), { timeZone: 'UTC', limits: limitsByChance(roll) });
    // Half of the time only a rule is added or a limit replaced, as people do it.
    const after = roll(2) === 0 ? rules([...before.rules, { ...(rulesByChance(roll)[0] as Rule), id: 'new' }], { timeZone: 'UTC', limits: roll(2) === 0 ? (before.limits ?? []) : limitsByChance(roll) }) : rules(rulesByChance(roll), { timeZone: 'UTC', limits: limitsByChance(roll) });
    const requests = Array.from({ length: 24 }, (_, index) => requestByChance(roll, START + index * 40 * MINUTE + roll(10) * MINUTE));
    const from = roll(3) === 0 ? 6 : 0;
    const history: PastRequest[] = await Promise.all(requests.map((one, index) => past(one, index, roll(8) !== 0)));
    const verdicts = await tried(before, after, history.slice(from), from === 0 ? undefined : Date.parse((requests[from] as PolicyRequest).at));
    const [was, is] = [(await decided(before, requests)).slice(from), (await decided(after, requests)).slice(from)];
    verdicts.forEach((verdict, index) => {
      seen[verdict.told] += 1;
      const label = `seed ${seed}, request ${index}: ${JSON.stringify(verdict)} ${was[index]} ${is[index]}`;
      if (verdict.told === 'same') assert.equal(is[index], was[index], label);
      if (verdict.told === 'different') assert.deepEqual([was[index], is[index]], [shown(verdict.before), shown(verdict.after)], label);
    });
  }
  t.diagnostic(JSON.stringify(seen));
  // It does say something: not knowing is no way out.
  assert.ok(seen.same > 500 && seen.different > 300, JSON.stringify(seen));
});
