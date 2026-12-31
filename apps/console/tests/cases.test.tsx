/** @jsxRuntime automatic */
/** A request that waits for a person, as staff see it: what is on record, what was said, and that nothing goes to a customer that nobody meant to send. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EMPTY, againIn, answered, hasNew, idsOf, isNewer, offered, sending, suggested, typed } from '../src/cases.js';
import type { Action, Json, ListBlock, Row } from '../src/definition.js';
import { contextOf, requestOf, withChoices } from '../src/form.js';
import { SCREENS } from '../src/screens/index.js';
import { ar } from '../src/texts/ar.js';
import { en } from '../src/texts/en.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { Answer } from '../src/ui/Answer.js';
import { BlockBody } from '../src/ui/BlockView.js';
import { ChangeView } from '../src/ui/ChangeView.js';
import { CaseBody, Left } from '../src/ui/cases/CaseView.js';
import type { CaseWork } from '../src/ui/cases/work.js';
import { show, tagsOf, unreadable } from './helpers.js';

const TEXTS = { en, ar } as const;
const nothing = (): void => undefined;
const later = async (): Promise<void> => undefined;
const list = SCREENS.find(({ id }) => id === 'cases')?.blocks[0] as ListBlock;
const ACTS = list.rowActions ?? [];
const act = (id: string): Action => ACTS.find((one) => one.id === id) as Action;
const NOW = '2026-12-30T09:00:00.000Z';
const deed = (action: string, outcome: string, more: Row = {}): Row => ({ action, outcome, receipts: [], at: NOW, ...more });
const EVIL = '<img src=x onerror=alert(1)>';

const MINE: Row = {
  id: 'case_1', state: 'taken', queue: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' }, reasons: [{ why: 'policy', at: NOW }, { why: 'asked', at: NOW }], since: NOW, yours: true, holder: { id: 'demo-desk', since: NOW }, owedSince: NOW, sequence: 7,
  customerId: 'cust-1', level: 'authenticated', locale: 'en', channel: 'web', missing: true, behindSignIn: true, textRemoved: false, due: { at: NOW, what: 'not_in_time' },
  lines: [
    { from: 'customer', text: `cancel order DS-10006 ${EVIL}`, at: NOW, level: 'anonymous', marks: ['card_number'] },
    { from: 'assistant', text: 'A person will look at it.', at: NOW, level: 'authenticated', deeds: [deed('orders.cancel_order', 'passed_on')] },
    { from: 'staff', text: 'Good morning.', at: NOW, level: 'authenticated', by: 'demo-desk', fetched: false }, { from: 'staff', text: 'I was here before.', at: NOW, level: 'authenticated', by: 'demo-desk-2', fetched: true },
  ],
  notes: [{ text: 'called the warehouse', at: NOW, by: 'demo-desk-2' }],
  summary: { why: { why: 'policy', at: NOW }, asked: ['cancel order DS-10006'], done: [deed('orders.cancel_order', 'done', { receipts: ['rcp_9'] })], refused: [deed('orders.refund', 'refused', { reason: 'policy_denied' })], failed: [], unknown: [deed('orders.change_address', 'unknown', { reason: 'outcome_unknown' })], passedOn: [], open: [deed('orders.track_order', 'asked')] },
  worded: { text: 'The customer cancels orders.', whole: false }, runs: [{ id: 'r', title: { en: 'Return with a check' }, waitsFor: 'approval' }],
};
const MASKED: Row = { ...MINE, yours: false, customerId: '[masked]', summary: '[masked]', notes: ['[masked]'], worded: { text: '[masked]', whole: false }, lines: (MINE['lines'] as readonly Row[]).map((line) => ({ ...line, text: '[masked]' })) };
const work = (more: Partial<CaseWork> = {}): CaseWork => ({ one: MINE, gone: false, unread: undefined, problem: undefined, busy: false, draft: EMPTY, offers: undefined, read: later, act: later, type: nothing, suggest: later, use: nothing, send: later, ...more });
const body = (one: Row, language: 'en' | 'ar' = 'en', more: Partial<CaseWork> = {}, acts = ACTS): string => show(<section><h2>x</h2><CaseBody one={one} work={work(more)} acts={acts} onChoose={nothing} /></section>, language).replaceAll('<!-- -->', '');
const buttonsOf = (html: string): string[] => [...html.matchAll(/<button[^>]*>([^<]*)</g)].map(([, name]) => name as string);

for (const language of ['en', 'ar'] as const) {
  const texts = TEXTS[language];
  test(`whoever has it reads what is on record, what was said and what happens by itself, ${language}`, () => {
    const html = body(MINE, language);
    assert.deepEqual(unreadable(html), []);
    assert.equal(tagsOf(html, 'img').length, 0, 'what a customer writes is text');
    assert.doesNotMatch(html, /undefined|\[object Object\]|>[yv]\.[a-z]/);
    for (const text of [texts['y.done'], texts['y.unknown'], texts['y.refused'], texts['y.stands'], texts['y.dueBack'], texts['y.missing'], texts['y.behindSignIn'], texts['y.markCard'], texts['y.notFetched'], texts['y.fetched'], texts['y.you'], `${texts['y.colleague']} demo-desk-2`, texts['y.runs'], texts['y.askedAgain'], `${texts['y.atLevel']}: ${texts['v.anonymous']}`, 'rcp_9', 'policy_denied', 'called the warehouse', 'cust-1']) assert.ok(html.includes(text), text);
    // What nobody knows stands under a heading of its own, and not among what was done.
    const under = (title: string): string => html.slice(html.indexOf(`<h4>${title}</h4>`)).split('</ul>')[0] as string;
    assert.match(under(texts['y.unknown']), /orders\.change_address/);
    assert.doesNotMatch(under(texts['y.done']), /orders\.change_address/);
    assert.ok(!html.includes(`<h4>${texts['y.failed']}</h4>`), 'nothing failed');
    assert.deepEqual(buttonsOf(html), [texts['y.send'], texts['y.suggest'], texts['y.still'], texts['a.note'], texts['y.putBack'], texts['y.end']]);
  });

  test(`the words of a machine are marked as that, and say when they are not about everything, ${language}`, () => {
    const machine = (one: Row): string => /<div class="machine-words">.*?<\/div>/s.exec(body(one, language))?.[0] ?? '';
    for (const text of [texts['y.worded'], texts['y.wordedHint'], texts['y.wordedPart'], 'The customer cancels orders.']) assert.ok(machine(MINE).includes(text), text);
    assert.ok(!machine({ ...MINE, worded: { text: 'x', whole: true } }).includes(texts['y.wordedPart']));
    assert.equal(machine({ ...MINE, worded: undefined as unknown as Json }), '');
  });

  test(`whoever does not have it sees that something is hidden, and can write nothing, ${language}`, () => {
    const html = body(MASKED, language);
    assert.deepEqual(unreadable(html), []);
    assert.ok(html.includes(texts['y.notYours']) && html.includes(`<span class="none">${texts['y.masked']}</span>`));
    assert.deepEqual([buttonsOf(html), tagsOf(html, 'textarea').length], [[], 0]);
    assert.deepEqual(buttonsOf(body({ ...MASKED, state: 'waiting' }, language)), [texts['y.take']]);
    assert.deepEqual(buttonsOf(body({ ...MASKED, state: 'waiting' }, language, {}, [act('open')])), [], 'the button is there for whoever may');
    assert.deepEqual(buttonsOf(body({ ...MASKED, state: 'closed' }, language)), []);
  });
}

test('once the text is gone nobody is told that nothing was said', () => {
  const html = body({ ...MASKED, state: 'closed', lines: [], notes: [], textRemoved: true, missing: false });
  assert.ok(html.includes(en['y.textRemoved']) && !html.includes(en['y.noLines']));
  assert.ok(body({ ...MINE, lines: [] }).includes(en['y.noLines']));
});

test('a message that did not go says why, and only personal data can be sent after a question', () => {
  const held = (why: string, kinds: readonly string[] = []): string => body(MINE, 'en', { draft: { text: 'x', held: { why, kinds } } });
  assert.match(held('belongs_here', ['email', 'phone']), /role="alert">.*an e-mail address, a telephone number\./s);
  assert.ok(buttonsOf(held('belongs_here')).includes(en['y.belongsSend']));
  for (const [why, text] of [['card_number', en['y.heldCard']], ['secret', en['y.heldSecret']]] as const) assert.deepEqual([held(why).includes(text), buttonsOf(held(why)).includes(en['y.belongsSend'])], [true, false]);
  assert.ok(body(MINE, 'en', { draft: { text: 'x'.repeat(2001) } }).includes(en['y.tooLong']));
  assert.ok(!body(MINE, 'en', { draft: { text: 'x'.repeat(2000) } }).includes(en['y.tooLong']));
});

test('a suggestion stands there with its source, and as text', () => {
  const offers: Row[] = [{ id: 'a', kind: 'approved', text: `Yes. ${EVIL}`, source: { sourceId: 'returns', title: 'Returns' } }, { id: 'b', kind: 'passage', text: 'Within 21 days.', heading: 'Returning', more: true, source: { sourceId: 'terms' } }];
  const html = body(MINE, 'en', { offers });
  assert.deepEqual([unreadable(html), tagsOf(html, 'img').length], [[], 0]);
  assert.match(html, /Approved answer: <bdi>Returns<\/bdi>.*From a document: <bdi>terms<\/bdi> · <bdi>Returning<\/bdi>.*says more at this place/s);
  assert.ok(html.includes('aria-label="Put into the field: Returns"') && html.includes(en['y.suggestionsHint']));
  assert.ok(body(MINE, 'en', { offers: [] }).includes(en['y.noSuggestion']));
});

test('the same words go with the same key until they went, and other words with another', () => {
  let made = 0;
  const key = (): string => `key-${(made += 1)}`;
  const first = sending(typed(EMPTY, ' Hello '), key, false);
  assert.deepEqual(first.input, { text: 'Hello', key: 'key-1', belongs: false });
  assert.equal(sending(first.draft, key, false).input['key'], 'key-1', 'no answer came: it is sent again and arrives once');
  const held = answered(first.draft, { sent: false, why: 'belongs_here', kinds: ['email'] });
  assert.deepEqual([held.held, sending(held, key, true).input], [{ why: 'belongs_here', kinds: ['email'] }, { text: 'Hello', key: 'key-1', belongs: true }]);
  const other = typed(held, 'Hello you');
  assert.deepEqual([other.held, sending(other, key, false).input['key']], [undefined, 'key-2'], 'what was held is about other words');
  assert.deepEqual(answered(first.draft, { sent: true }), EMPTY);
  assert.deepEqual(answered(typed(first.draft, 'Hello and more'), { sent: true }), { text: 'Hello and more' }, 'what was written meanwhile stays');
  assert.equal(answered(typed(first.draft, 'Hello and more'), { sent: false, why: 'secret' }).held, undefined);
});

test('a suggestion goes into the field below what is there, and is named as long as something of it can be', () => {
  const put = suggested(typed(EMPTY, 'Good morning.\n'), { id: 'a', text: 'Yes.' });
  assert.deepEqual([put.text, put.from], ['Good morning.\n\nYes.', 'a']);
  assert.equal(suggested(EMPTY, { id: 'a', text: 'Yes.' }).text, 'Yes.');
  assert.equal(sending(typed(put, 'Yes, it is.'), () => 'k', false).input['suggestion'], 'a', 'the platform compares the words itself');
  assert.equal(typed(typed(put, ' '), 'My own').from, undefined);
  assert.deepEqual([offered(put, ['b']).from, offered(put, ['b', 'a']).from], [undefined, 'a']);
});

test('what is shown is never replaced by something older, and is asked for more seldom while nobody looks or answers', () => {
  assert.deepEqual([isNewer(undefined, { sequence: 1 }), isNewer({ sequence: 7 }, { sequence: 6 }), isNewer({ sequence: 7 }, { sequence: 7 }), isNewer({ sequence: 7 }, { sequence: 9, unchanged: true })], [true, false, true, false]);
  assert.deepEqual([againIn(false, 0), againIn(true, 0), againIn(false, 2), againIn(false, 99)], [4000, 20_000, 16_000, 60_000]);
  assert.deepEqual([hasNew(['a', 'b'], ['b']), hasNew(['a'], ['a', 'c'])], [false, true]);
  assert.deepEqual(idsOf({ items: [{ id: 'a' }] }), ['a']);
});

test('what can be done in a request stands in it and not in the list, and an open one is the only thing the list offers', () => {
  const html = show(<BlockBody block={list} loaded={{ at: 'ready', answer: { items: [{ ...MINE, state: 'waiting', yours: true }] } }} asked={{ typed: {} }} onAsk={nothing} onChoose={nothing} />);
  assert.deepEqual([...html.matchAll(/<div class="row-actions">(.*?)<\/div>/g)].flatMap(([, inside]) => buttonsOf(inside as string)), [en['y.open']]);
  assert.ok(!html.includes('cust-1'));
});

test('a request is put back into a queue that there is, by its title, or into its own', () => {
  const context = contextOf({ id: 'case_1' }, { settings: { queues: [{ name: 'service', title: { en: 'Customer service' } }, { name: 'claims', title: { en: 'Claims', ar: 'المطالبات' } }] }, version: 1 });
  const form = (language: 'en' | 'ar'): string => show(<ActionForm action={act('put-back')} context={context} columns={[]} busy={false} problem={undefined} checked={undefined} onStep={nothing} onCancel={nothing} />, language);
  assert.match(form('en'), /<option value="" selected="">The same queue<\/option><option value="service">Customer service<\/option><option value="claims">Claims<\/option>/);
  assert.match(form('ar'), /<option value="claims">المطالبات<\/option>/);
  assert.ok(form('en').includes(en['y.noteHint']), 'whoever writes a note knows who may read it');
  assert.equal(tagsOf(form('en'), 'pre').length, 0);
  assert.deepEqual(requestOf(act('put-back'), { queue: 'claims', note: '' }, context), { path: '/cases/case_1/put-back', input: { queue: 'claims' } });
  const [field] = act('put-back').fields ?? [];
  assert.deepEqual(field && withChoices(field, contextOf({ id: 'x' }, { settings: null }), 'en', en).choices, []);
});

test('whoever asks for queues and whoever decides on them read what is kept from then on', () => {
  const keeps = { en: 'From now on the text of conversations is kept when a person is needed, for 90 days after it has ended.', ar: 'من الآن فصاعدًا يُحفظ نص المحادثات عندما تكون هناك حاجة إلى شخص، وذلك لمدة 90 يومًا بعد انتهائها.' };
  const block = SCREENS.find(({ id }) => id === 'handoff')?.blocks[0];
  const change = block?.actions?.find(({ id }) => id === 'change') as Action;
  const asks = show(<ActionForm action={change} context={contextOf({ settings: null, version: 0, keeps })} columns={[]} busy={false} problem={undefined} checked={undefined} onStep={nothing} onCancel={nothing} />, 'ar');
  assert.ok(asks.includes(`<bdi>${keeps.ar}</bdi>`) && asks.includes('answerMinutes'));
  const asked = { change: { kind: 'runtime.handoff.set', subject: 'settings:handoff', status: 'pending', payload: { settings: {}, replaces: 0, keeps } }, content: { current: null, wanted: { queues: [], keeps } } };
  for (const language of ['en', 'ar'] as const) assert.ok(show(<ChangeView answer={asked} />, language).includes(`<strong>${TEXTS[language]['y.keeps']}:</strong> ${keeps[language]}`));
  assert.ok(!show(<ChangeView answer={{ ...asked, change: { ...asked.change, payload: { settings: null, replaces: 1, keeps: null } }, content: { current: {}, wanted: null } }} />).includes(en['y.keeps']));
  const off = block?.actions?.find(({ id }) => id === 'off') as Action;
  assert.deepEqual([off.when?.({ settings: null }), off.when?.({ settings: {} })], [false, true]);
});

test('what was being written when the request went to somebody else is there to copy, and is said not to have gone', () => {
  const html = show(<Left text="I will look at it." />);
  assert.ok(html.includes(en['y.leftOver']) && html.includes('I will look at it.'));
});

test('who ends a request that holds no more notes reads that theirs was not kept', () => {
  for (const language of ['en', 'ar'] as const) {
    const said = (answer: Row): string => show(<Answer action={act('end')} answer={answer} />, language);
    assert.ok(said({ done: true, noteKept: false }).includes(TEXTS[language]['y.noteNotKept']));
    assert.equal(said({ done: true }).includes(TEXTS[language]['y.noteNotKept']), false);
  }
});
