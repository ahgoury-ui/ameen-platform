/** @jsxRuntime automatic */
/** What the second person reads before anything else: in words, in both languages, with the words of a hostile document as text. And nobody loses what they typed without being asked. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, type Language } from '../src/App.js';
import type { Row } from '../src/definition.js';
import { mayLeave, setUnsaved } from '../src/leaving.js';
import { summaryOf, type Summary } from '../src/summary.js';
import { ChangeView } from '../src/ui/ChangeView.js';
import { show, tagsOf, unreadable } from './helpers.js';

const EVIL = '<img src=x onerror=alert(1)>"\'';
const SUMMARY: Summary = {
  title: 'Deliveries', preparedBy: 'alice', describedBy: EVIL,
  system: { id: 'deliveries', name: EVIL, kind: 'rest', address: 'https://deliveries.example', region: 'local', credential: 'env:DELIVERIES_KEY', sentAs: 'x-api-key', readOnly: false, isNew: false, changes: [{ what: 'name', from: 'Old', to: EVIL }, { what: 'operation_added', name: 'move' }], alsoSet: { runAs: 'caller' } },
  actions: [{
    action: 'custom.move', operation: 'move', title: { en: 'Move', ar: 'تغيير' }, isNew: true, does: 'write', riskTier: 'high', confirmation: 'always', calls: 'POST /move', agent: 'a/b', phrases: ['move my delivery'],
    customerFrom: 'sign-in-and-asked', customerIn: ['/path/customerId'], asksFor: [{ field: '/body/account', name: 'account', question: { en: 'Which account?' }, couldName: 'person' }, { field: '/body/slot', name: 'slot', question: { en: 'When?' }, values: ['early', 'late'] }],
    always: [{ field: '/body/channel', value: 'chat' }], notSent: ['/body/note'], shows: [{ from: '/card', as: 'card', masked: true, personal: true }], notShown: ['/token'],
    departures: [{ code: 'lower_risk' }, { code: 'asked_for_a_person', field: '/body/account' }, { code: 'code_of_tomorrow' }], described: { title: EVIL, description: EVIL },
  }],
  assistant: { brand: { name: 'Mira' }, brandNow: { name: 'Before' }, notices: [{ locale: 'en', text: EVIL }], speaksOfPerson: ['Live support, Mira'], alwaysSaid: [{ locale: 'en', text: 'You are talking to an automated assistant.' }] },
  rules: { firstOfTenant: true, kept: ['own-move'], changes: [{ rule: 'own-look', action: 'custom.look', from: 'allow', to: 'confirm' }] }, moves: [{ text: 'close my account', from: 'generic.close', to: 'custom.move' }],
};
const answer = (parts: readonly object[], status = 'pending'): Row => ({ change: { id: 'chg_1', kind: 'connect.publish', status, payload: { draft: 'd', plan: 'p' }, maker: { id: 'alice' } }, content: { parts } }) as unknown as Row;
const PARTS = [{ part: 'summary', current: null, wanted: SUMMARY }, { part: 'connectors', current: [], wanted: [{ id: 'raw-connector' }] }];

for (const language of Object.keys(LANGUAGES) as Language[]) {
  const { texts } = LANGUAGES[language];
  test(`the second person reads in words what is approved, ${language}`, () => {
    const html = show(<ChangeView answer={answer(PARTS)} />, language);
    assert.deepEqual(unreadable(html), []);
    assert.equal(tagsOf(html, 'img').length, 0);
    assert.doesNotMatch(html, /undefined|\[object Object\]|>[a-z]\.[A-Za-z_]+</);
    const said = (...found: readonly string[]): void => found.forEach((text) => assert.ok(html.includes(text), text));
    said('https://deliveries.example', 'env:DELIVERIES_KEY', 'x-api-key', 'runAs: caller', 'custom.move', 'POST /move', 'move my delivery', '/path/customerId', '/body/channel: chat', '/body/note', '/token', 'own-move', 'own-look', 'custom.look', 'Live support, Mira', 'code_of_tomorrow', 'close my account', 'You are talking to an automated assistant.', 'early', 'late');
    said(...(['c.systemInUse', 'c.changeAdded', 'c.whoseBoth', 'c.couldNamePerson', 'c.alwaysConfirmed', 'd.lower_risk', 'd.asked_for_a_person', 'c.neverHuman', 'c.firstRules', 'c.moves', 'c.maskedValue', 'c.speaksOfPerson', 'c.ruleChanges', 'c.ruleAllow', 'c.ruleConfirm', 'c.rulesKept'] as const).map((key) => texts[key]));
    // The system and its credential first, the settings themselves last and still there.
    const at = (text: string): number => html.indexOf(text);
    assert.ok(at('env:DELIVERIES_KEY') < at('POST /move') && at('POST /move') < at(texts['c.neverHuman']) && at(texts['c.neverHuman']) < at(texts['u.rawParts']) && at(texts['u.rawParts']) < at('raw-connector'));
  });

  test(`a request whose content is gone, one of another kind and one with moves are shown as well, ${language}`, () => {
    const { content: _content, ...gone } = answer([], 'applied');
    assert.ok(show(<ChangeView answer={gone as Row} />, language).includes(texts['u.contentGone']));
    const asked = { change: { id: 'chg_3', kind: 'pack.overlay', status: 'pending' }, moves: SUMMARY.moves } as unknown as Row;
    assert.ok(show(<ChangeView answer={asked} />, language).includes('close my account'), 'whoever asks is told at once');
    assert.ok(show(<ChangeView answer={answer([{ part: 'summary', current: null, wanted: { of: 'another server' } }])} />, language).includes('another server'));
    const overlay = { change: { id: 'chg_2', kind: 'pack.overlay', status: 'pending' }, content: { current: null, wanted: { a: 1 }, moves: SUMMARY.moves } } as unknown as Row;
    assert.ok(show(<ChangeView answer={overlay} />, language).includes('close my account'));
  });
}

test('a summary is one only with everything in it', () => {
  assert.equal(summaryOf(SUMMARY as never), SUMMARY);
  for (const wrong of [undefined, null, 'x', [], {}, { ...SUMMARY, moves: undefined }]) assert.equal(summaryOf(wrong as never), undefined);
});

test('whoever has something unsaved is asked before it is lost, once', () => {
  const asked: string[] = [];
  const say = (yes: boolean) => (question: string): boolean => (asked.push(question), yes);
  setUnsaved(false);
  assert.equal(mayLeave('Lose it?', say(false)), true, 'nothing to lose, nothing to ask');
  setUnsaved(true);
  assert.deepEqual([mayLeave('Lose it?', say(false)), mayLeave('Lose it?', say(true)), mayLeave('Lose it?', say(false))], [false, true, true]);
  assert.deepEqual(asked, ['Lose it?', 'Lose it?']);
});
