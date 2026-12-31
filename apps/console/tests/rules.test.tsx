/** @jsxRuntime automatic */
/** The editor of rules and the view of an effect: what they show in both languages, and that nothing of a rule set is lost in between. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Effect } from '../src/effect.js';
import { effectState } from '../src/effect.js';
import type { Json, Row, RulesBlock } from '../src/definition.js';
import { asked, issuesAt, issuesElsewhere, lineOf, moved, reshaped, valueOf, withEffect, withKind } from '../src/rules.js';
import { SCREENS } from '../src/screens/index.js';
import { ar } from '../src/texts/ar.js';
import { en } from '../src/texts/en.js';
import { ChangeView } from '../src/ui/ChangeView.js';
import { ConditionView } from '../src/ui/rules/ConditionView.js';
import { EffectView } from '../src/ui/rules/EffectView.js';
import { RowCard } from '../src/ui/rules/RowCard.js';
import { LimitForm, RuleForm } from '../src/ui/rules/RuleForm.js';
import { RulesView } from '../src/ui/rules/RulesView.js';
import { contentOf, writtenOf } from '../src/ui/rules/work.js';
import { show, unreadable } from './helpers.js';

const TEXTS = { en, ar } as const;
const LANGUAGES = ['en', 'ar'] as const;
const nothing = (): void => undefined;
const editor = SCREENS.flatMap(({ blocks }) => blocks).find((block): block is RulesBlock => block.kind === 'rules') as RulesBlock;
const [NIGHT, LARGE] = [{ field: 'time.clock', op: 'time_between', value: ['22:00', '06:00'] }, { field: 'args.total', op: 'gt', value: '100.00' }];
const RULE: Row = { id: 'large-at-night', description: 'Large ones', when: { all: [LARGE, { not: { any: [NIGHT, { field: 'customer.authLevel', op: 'eq', value: 'step_up' }] } }] }, effect: 'confirm', confirmation: { dualControl: true, prompt: { en: 'Sure?' } }, reason: { code: 'large', message: 'Too much' } };
const RULES: Row = { schema: 1, version: 'own-1', timeZone: 'Asia/Dubai', amount: { field: 'args.total' }, rules: [RULE, { id: 'rest', when: { field: 'action.id', op: 'exists', value: true }, effect: 'allow' }], limits: [{ id: 'few', kind: 'velocity', actions: ['orders.*'], per: 'customer', windowSeconds: 60, maxCount: 2 }] };

const EFFECT: Effect = {
  period: { days: 30, from: '2026-12-01T00:00:00.000Z', to: '2026-12-30T00:00:00.000Z', cut: 'requests' }, requests: 1234, same: 1000, notLooked: 4,
  unknown: { total: 30, facts: 10, argument: 15, limit: 5, fields: ['args.note'] },
  different: { total: 200, furtherGroups: 3, groups: [{ before: { effect: 'allow', by: ['rest'] }, after: { effect: 'confirm', secondPerson: true, by: ['large-at-night'] }, count: 200 }] },
  samples: [{ receipt: 'rcp_1', at: '2026-12-20T00:00:00.000Z', action: 'orders.x', before: { effect: 'allow', by: [] }, after: { effect: 'deny', by: [] } }, { receipt: 'rcp_2', at: '2026-12-20T00:00:00.000Z', action: 'orders.x', because: 'facts' }],
  forApproval: true, madeAt: '2026-12-30T00:00:00.000Z', madeBy: { id: 'demo-risk' },
};

for (const language of LANGUAGES) {
  const texts = TEXTS[language];
  test(`the editor, ${language}: every rule and limit is a row, and every part of one has a name`, () => {
    const html = show(<RulesView block={editor} answer={{ from: 'rules_in_force', start: RULES }} />, language);
    assert.deepEqual(unreadable(html), []);
    assert.match(html, /<code dir="ltr">amount<\/code>/, 'where the quantity is found has no field here, and that it is there is said');
    for (const text of ['large-at-night', 'rest', 'few', texts['q.addRule'], texts['q.make'], texts['q.store']]) assert.ok(html.includes(text), text);
    for (const form of [<RuleForm row={RULE} onChange={nothing} />, <LimitForm row={(RULES['limits'] as readonly Row[])[0] as Row} onChange={nothing} />, <LimitForm row={{ id: 'one', kind: 'ceiling', actions: ['*'], max: '10' }} onChange={nothing} />, <ConditionView condition={RULE['when'] as Json} name="1" onChange={nothing} />]) {
      const shown = show(<section><h3>x</h3>{form}</section>, language);
      assert.deepEqual(unreadable(shown), []);
      assert.doesNotMatch(shown, /undefined|\[object Object\]|>q\.[a-z]/);
    }
    // The names of the fields differ, so that whoever hears them knows which condition they are in.
    const labels = [...show(<ConditionView condition={RULE['when'] as Json} name="1" onChange={nothing} />, language).matchAll(/<label[^>]*>([^<]*)</g)].map(([, label]) => label);
    assert.equal(new Set(labels).size, labels.length, labels.join('|'));
  });

  test(`what is wrong stands at the row it is about, in words and not by colour, ${language}`, () => {
    const issues = issuesAt([{ path: '$.rules[1].when.value', message: 'must be true or false' }, { path: '$.rules[10].id', message: 'other' }], '$.rules[1]');
    assert.deepEqual(issues, [{ path: 'when.value', message: 'must be true or false' }]);
    const row = show(<RowCard number={2} of={3} name="rest" line="" outcome="x" issues={issues} fresh onMove={nothing} onRemove={nothing}><p>form</p></RowCard>, language);
    assert.ok(row.includes(texts['q.wrongHere']) && row.includes('when.value') && row.includes('must be true or false'));
    assert.deepEqual(issuesElsewhere([{ path: '$.timeZone', message: 'x' }, { path: '$.limits[0].id', message: 'y' }]), [{ path: '$.timeZone', message: 'x' }]);
  });

  test(`an effect, ${language}: what cannot be told is said first, with the reason, and a cut is said`, () => {
    const html = show(<section><h3>x</h3><EffectView effect={EFFECT} /></section>, language);
    assert.deepEqual(unreadable(html), []);
    const places = [texts['q.unknown'], texts['q.different'], texts['q.same'], texts['q.notLooked']].map((text) => html.indexOf(`<dt>${text}`));
    assert.ok(places.every((place, index) => place > (places[index - 1] ?? 0)), places.join(' '));
    for (const text of [texts['q.cut.requests'], texts['q.unknownNote'], texts['q.becauseFacts'], texts['q.becauseArgument'], texts['q.becauseLimit'], 'args.note', 'large-at-night', texts['q.secondPerson'], texts['q.furtherGroups'], texts['v.confirm']]) assert.ok(html.includes(text.replaceAll('\'', '&#x27;')), text);
    const whole = show(<section><h3>x</h3><EffectView effect={{ ...EFFECT, notLooked: 0, unknown: { total: 0, facts: 0, argument: 0, limit: 0, fields: [] }, period: { days: 30, from: EFFECT.period.from, to: EFFECT.period.to } }} /></section>, language);
    assert.ok(!whole.includes(texts['q.onlyALook']) && show(<EffectView effect={{ ...EFFECT, forApproval: false }} />, language).includes(texts['q.onlyALook']));
    assert.ok(whole.includes(`<dt>${texts['q.unknown']}</dt>`), 'that there is none of them is said too');
    assert.ok(!whole.includes(texts['q.unknownNote'].replaceAll('\'', '&#x27;')));
  });

  test(`a change of rules shows its effect, or that nobody made it, or that there was nothing to try it on, ${language}`, () => {
    const answer: Row = { change: { id: 'chg_1', kind: 'policy.rule_set', status: 'pending' }, content: { current: {}, wanted: RULES } };
    const view = (effect: Json | undefined, may = true): string => show(<ChangeView answer={effect === undefined ? answer : { ...answer, effect }} />, language, { may: () => may, isRecorded: () => false });
    const has = (html: string, text: string): boolean => html.includes(text.replaceAll('\'', '&#x27;'));
    assert.ok(has(view({ state: 'missing' }), texts['q.missing']) && view({ state: 'missing' }).includes(`>${texts['q.make']}</button>`));
    assert.ok(!view({ state: 'missing' }, false).includes(`>${texts['q.make']}</button>`), 'who may not make it has no button for it');
    assert.ok(has(view({ state: 'no_history' }), texts['q.noHistory']));
    assert.ok(has(view({ state: 'not_known' }), texts['q.notKnown']) && view({ state: 'not_known' }).includes(`>${texts['q.make']}</button>`), 'nothing is claimed, and an effect can be made');
    assert.ok(view({ state: 'made', effect: EFFECT as unknown as Json }).includes(texts['q.whatDiffers']));
    assert.ok(!view(undefined).includes(texts['q.effect']), 'a change without rules says nothing of it');
    assert.equal(effectState({ effect: { state: 'made', effect: { requests: 'many' } } }), undefined);
  });
}

test('a rule set goes through the editor and comes out as it was, with what has no field here', () => {
  assert.deepEqual(contentOf(writtenOf(RULES)), RULES);
  const { limits: _limits, ...without } = RULES;
  assert.equal('limits' in contentOf(writtenOf(without)), false);
  assert.deepEqual(contentOf(writtenOf({ ...without, limits: [] }))['limits'], []);
});

test('conditions are put together in another way without losing one', () => {
  const [one, two] = [LARGE, NIGHT] as unknown as [Row, Row];
  assert.deepEqual(reshaped(one, 'all'), { all: [one] });
  assert.deepEqual(reshaped({ all: [one, two] }, 'any'), { any: [one, two] });
  assert.deepEqual(reshaped({ all: [one, two] }, 'not'), { not: { all: [one, two] } });
  assert.deepEqual(reshaped({ any: [one] }, 'not'), { not: one });
  assert.deepEqual(reshaped({ not: one }, 'all'), { all: [{ not: one }] });
  assert.equal(lineOf({ not: { any: [one] } }), 'not(any(args.total gt "100.00"))');
});

test('a value is what the field takes, and is dropped only where it no longer fits', () => {
  assert.equal(valueOf('time.hour', 'gte', '22'), 22);
  assert.deepEqual(valueOf('time.dayOfWeek', 'in', '6\n7'), [6, 7]);
  assert.deepEqual([valueOf('args.gift', 'eq', 'true'), valueOf('action.id', 'eq', 'true'), valueOf('args.total', 'gt', '100.00')], [true, 'true', '100.00']);
  assert.deepEqual(asked(LARGE as Row, { op: 'lte' }), { ...LARGE, op: 'lte' });
  assert.deepEqual(asked(LARGE as Row, { field: 'time.clock' }), { field: 'time.clock', op: 'time_between', value: [] });
  assert.deepEqual(asked(LARGE as Row, { field: 'customer.authLevel' }), { field: 'customer.authLevel', op: 'gt', value: 'anonymous' });
  assert.deepEqual([valueOf('action.id', 'eq', ''), valueOf('action.id', 'in', 'a\n\nb\n'), valueOf('action.id', 'in', '')], [undefined, ['a', 'b'], []], 'nothing nobody wrote is sent as if somebody had');
  assert.equal('value' in asked(LARGE as Row, { field: 'action.id' }), false);
});

test('beside what is typed, what was there stays as it was, an empty text and a word that reads like a number or a truth too', () => {
  assert.deepEqual(valueOf('args.note', 'in', '\nnone\nother', ['', 'none']), ['', 'none', 'other']);
  assert.deepEqual(valueOf('args.note', 'in', '\nnone\n', ['', 'none']), ['', 'none'], 'a line that was only begun is nothing');
  assert.deepEqual(valueOf('args.note', 'in', 'none', ['', 'none']), ['none'], 'who takes the empty line out takes the empty text out');
  assert.deepEqual(valueOf('args.note', 'in', 'two\nlines\ntwo\nnew', ['two\nlines', 'two']), ['two\nlines', 'two', 'new'], 'a value with a line break is one value');
  assert.deepEqual(valueOf('args.note', 'in', 'two\nlines', ['two', 'two\nlines']), ['two\nlines'], 'one that was taken out does not come back as the first line of another');
  assert.deepEqual(valueOf('args.note', 'in', 'two\nlines\ntwo\nlines', ['two', 'lines', 'two\nlines']), ['two', 'lines', 'two\nlines'], 'and what nobody touched stays as it was');
  assert.deepEqual(valueOf('args.note', 'in', 'two\nline', ['two\nlines']), ['two', 'line'], 'and no longer that one when it was changed');
  assert.deepEqual(valueOf('args.gift', 'not_in', 'true\ntrue', ['true']), ['true', true]);
  assert.deepEqual(asked({ field: 'args.note', op: 'eq', value: '' }, { op: 'neq' }), { field: 'args.note', op: 'neq', value: '' });
});

test('what belongs to one effect or one kind of limit goes with it, and rows keep to their ends', () => {
  assert.deepEqual(Object.keys(withEffect(RULE, 'deny')).sort(), ['description', 'effect', 'id', 'reason', 'when']);
  assert.deepEqual(withEffect(RULE, 'confirm'), RULE);
  assert.deepEqual(withKind({ id: 'a', kind: 'velocity', actions: ['*'], per: 'customer', windowSeconds: 1, maxCount: 1, maxTotal: '5' }, 'ceiling'), { id: 'a', kind: 'ceiling', actions: ['*'], max: '0' });
  const velocity = withKind({ id: 'a', kind: 'ceiling', actions: ['*'], max: '5' }, 'velocity');
  assert.deepEqual(['max' in velocity, 'effect' in velocity], [false, false], 'one that refuses without saying so does so still');
  assert.equal(withKind({ id: 'a', kind: 'ceiling', actions: ['*'], max: '5', effect: 'escalate' }, 'velocity')['effect'], 'escalate');
  assert.deepEqual([moved([1, 2, 3], 1, -1), moved([1, 2, 3], 0, -1), moved([1, 2, 3], 2, 1)], [[2, 1, 3], [1, 2, 3], [1, 2, 3]]);
});
