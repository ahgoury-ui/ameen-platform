/** @jsxRuntime automatic */
/** The screen of a tenant's knowledge: what is read before something is asked for, and text of documents that is never more than text. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, Block, Row } from '../src/definition.js';
import { contextOf, requestOf, startsOf } from '../src/form.js';
import { SCREENS } from '../src/screens/index.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { BlockBody } from '../src/ui/BlockView.js';
import { Answer } from '../src/ui/Answer.js';
import { Differences } from '../src/ui/ChangeView.js';
import { documentOf, troubleWith } from '../src/ui/FieldInput.js';
import { show, tagsOf, unreadable } from './helpers.js';

const nothing = (): void => undefined;
const blocks = SCREENS.find(({ id }) => id === 'knowledge')?.blocks ?? [];
const actionAt = (block: string, action: string): Action => {
  const found = blocks.find(({ id }) => id === block) as Block;
  return [...(found.actions ?? []), ...(found.kind === 'list' ? (found.rowActions ?? []) : [])].find(({ id }) => id === action) as Action;
};
const TEXT = { items: [{ number: 1, heading: 'الإرجاع', text: 'تُعاد البضائع خلال 21 يومًا.' }, { number: 2, heading: '', text: '<img src=x onerror=alert(1)> [here](javascript:alert(1)) https://evil.example' }], version: 'v', inUse: false, hiddenParts: 2 };

test('whoever asks for a text to be used has all of it before their eyes, each passage in its own direction, and nothing in it is markup or a link', () => {
  const action = actionAt('sources', 'use');
  const html = show(<ActionForm action={action} columns={[]} context={contextOf({ id: 'returns', waits: true }, TEXT)} busy={false} problem={undefined} checked={undefined} onStep={nothing} onCancel={nothing} />, 'ar');
  for (const { text } of TEXT.items.slice(0, 1)) assert.ok(html.includes(`<p dir="auto">${text}</p>`));
  assert.ok(html.includes('&lt;img src=x'));
  assert.equal(tagsOf(html, 'img', 'a', 'pre').length, 0);
  assert.deepEqual(unreadable(html), []);
  assert.match(show(<Answer action={actionAt('sources', 'read')} answer={TEXT} />).replaceAll('<!-- -->', ''), /not used yet.*Left out: text that a reader does not see.*Places: 2/s);
  assert.doesNotMatch(show(<Answer action={actionAt('sources', 'read')} answer={TEXT} />), /pictures, drawings/);
});

test('whoever approves is told on which page, sheet or slide a passage stands, and that pictures were not read', () => {
  const items = [{ kind: 'page', number: 3, to: 4 }, { kind: 'sheet', number: 2, name: '<b>Fees</b>' }, { kind: 'slide', number: 5 }, null, { kind: 'constructor', number: 1 }].map((place, index) => ({ number: index + 1, heading: '', text: 'x', place }));
  const [html, arabic] = ['en', 'ar'].map((locale) => show(<Answer action={actionAt('sources', 'read')} answer={{ ...TEXT, items, pictures: 1 }} />, locale as 'en'));
  assert.deepEqual([...(html as string).matchAll(/<p class="small">(.*?)<\/p>/g)].map(([, said = '']) => said.replaceAll('<!-- -->', '')), ['Page 3–4', 'Sheet 2: <bdi>&lt;b&gt;Fees&lt;/b&gt;</bdi>', 'Slide 5']);
  assert.match(html as string, /pictures, drawings or pages without text/);
  assert.match((arabic as string).replaceAll('<!-- -->', ''), /صفحة [3٣]–[4٤]/);
});

test('what is in doubt is said with how often, and does not speak of styles', () => {
  const html = show(<Answer action={actionAt('sources', 'read')} answer={{ ...TEXT, hiddenParts: 0, unreadStyles: 7 }} />).replaceAll('<!-- -->', '');
  assert.match(html, /In doubt: the look or the layout[^<]* Places: 7</);
  assert.doesNotMatch(html, /Left out|styles/);
});

test('a file that is not taken is told what to do about it', () => {
  const said = (name: string, size = 10) => troubleWith({ name, size });
  assert.deepEqual([said('old.doc'), said('Fees.XLSM'), said('fees.xls'), said('a.odt'), said('scan.jpg'), said('big.pdf', 4 * 1024 * 1024 + 1), said('none.pdf', 0), said('ok.docx'), said('ok.md', 5_000_000)], ['e.fileOther', 'e.fileMacros', 'e.fileOther', 'e.fileOther', 'e.filePicture', 'e.fileLarge', 'e.fileEmpty', undefined, undefined]);
});

test('a PDF or an Office file goes as its bytes, everything else as its text, and what is neither does not go', async () => {
  const file = (name: string, bytes: Uint8Array<ArrayBuffer>) => ({ name, arrayBuffer: async () => bytes.buffer });
  const bytes = Uint8Array.from({ length: 60_001 }, (_, index) => (index * 7) % 256);
  const sent = JSON.parse(await documentOf(file('Terms.PDF', bytes))) as { name: string; data: string };
  assert.deepEqual([sent.name, Buffer.from(sent.data, 'base64').equals(bytes)], ['Terms.PDF', true]);
  assert.equal(await documentOf(file('hours.md', new TextEncoder().encode('نفتح'))), '{"name":"hours.md","content":"نفتح"}');
  assert.equal(await documentOf(file('big.pdf', new Uint8Array(4 * 1024 * 1024 + 1))), '');
  await assert.rejects(documentOf(file('odd.md', bytes)));
  const add = actionAt('sources', 'add-file');
  assert.deepEqual(requestOf(add, { source: 'terms', title: 'Terms', file: '{"name":"a.pdf","data":"QQ=="}' }, {}), { path: '/knowledge/sources', input: { source: 'terms', title: 'Terms', name: 'a.pdf', data: 'QQ==', labels: [] } });
});

test('a question that is tried shows the approved answer, the passages with their source and age, and that there is nothing', () => {
  const action = actionAt('try', 'try');
  const found = show(<Answer action={action} answer={{ approved: { answer: 'wrap', text: 'Yes.' }, items: [{ number: 1, title: 'Returns', source: 'returns', text: 'Within 21 days.', score: 0.734, enough: true, address: 'https://a.example/', checkedAt: '2027-01-02T03:04:05.000Z' }] }} />);
  for (const words of ['Yes.', 'Returns', 'Within 21 days.', '73%', 'enough for an answer', 'https://a.example/', 'dateTime="2027-01-02T03:04:05.000Z"']) assert.ok(found.includes(words), words);
  assert.match(show(<Answer action={action} answer={{ approved: null, items: [] }} />), /Nothing was found/);
});

test('the text in use can be read while a next one waits', () => {
  const action = actionAt('sources', 'read-used');
  assert.deepEqual([{ waits: true, inUse: true }, { waits: true, inUse: false }, { waits: false, inUse: true }].map((row) => action.when?.(row)), [true, false, false]);
  assert.deepEqual(requestOf(action, {}, contextOf({ id: 'returns' })), { path: '/knowledge/sources/returns/text', input: { version: 'active' } });
});

test('whoever tries a question is told when the assistant would do something else with it', () => {
  const view = (more: Row): string => show(<Answer action={actionAt('try', 'try')} answer={{ approved: null, items: [{ number: 1, title: 'Returns', source: 'returns', text: 'Within 21 days.', score: 0.9, enough: true }], ...more }} />);
  assert.match(view({ instead: 'action', action: 'orders.track_order' }), /would carry out this action:.*orders\.track_order/s);
  assert.match(view({ instead: 'no_question', action: null }), /it is a request, a report, or about something of the customer/);
  assert.doesNotMatch(view({ instead: null, action: null }), /would/);
});

test('what differs in a change stands in the direction of its own language', () => {
  const html = show(<Differences now={{ text: ['The old text.'] }} after={{ text: ['تُعاد البضائع خلال 21 يومًا.'] }} caption="x" />);
  assert.match(html, /<code dir="auto">[^<]*تُعاد البضائع خلال 21 يومًا\.[^<]*<\/code>/);
  assert.equal(tagsOf(html, 'pre').filter((tag) => !tag.includes('dir="auto"')).length, 0);
});

test('a page is offered only where pages are read; elsewhere the next version of one is a file', () => {
  const offered = (row: Row): string[] => ['refresh', 'next-page', 'next-file'].filter((id) => actionAt('sources', id).when?.(row) === true);
  assert.deepEqual([offered({ address: 'https://a.example/', addresses: true }), offered({ address: 'https://a.example/', addresses: false }), offered({ address: null, addresses: true })], [['refresh', 'next-page'], ['next-file'], ['next-file']]);
  const list = blocks.find(({ id }) => id === 'sources') as Block;
  const view = (loaded: Parameters<typeof BlockBody>[0]['loaded']): string => show(<BlockBody block={list} loaded={loaded} asked={{ typed: {} }} onAsk={nothing} onChoose={nothing} />);
  assert.ok(view({ at: 'ready', answer: { items: [], addresses: true } }).includes('Add a page'));
  for (const loaded of [{ at: 'ready', answer: { items: [], addresses: false } }, { at: 'loading' }] as const) assert.deepEqual([view(loaded).includes('Add a file'), view(loaded).includes('Add a page')], [true, false]);
});

test('a file goes with its name, and the terms of a page that nobody changed are sent as they are', () => {
  const add = actionAt('sources', 'add-file');
  const typed = { source: 'hours', title: 'Hours', file: '{"name":"hours.md","content":"We open at nine."}', labels: 'members\n' };
  assert.deepEqual(requestOf(add, typed, {}), { path: '/knowledge/sources', input: { source: 'hours', title: 'Hours', name: 'hours.md', content: 'We open at nine.', labels: ['members'] } });
  assert.deepEqual(requestOf(add, { ...typed, file: '' }, {}), { mistakes: { file: 'e.required' } });
  const row: Row = { id: 'returns', title: 'Returns', address: 'https://a.example/', refreshHours: 24, locale: 'ar', labels: ['members'], expiresAt: null };
  const change = actionAt('sources', 'next-page');
  assert.deepEqual(requestOf(change, startsOf(change.fields ?? [], contextOf(row)), contextOf(row)), { path: '/knowledge/sources', input: { source: 'returns', replace: true, title: 'Returns', url: 'https://a.example/', refreshHours: 24, locale: 'ar', labels: ['members'] } });
});
