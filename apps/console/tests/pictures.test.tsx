/** @jsxRuntime automatic */
/** What was read from pictures, as whoever compares and approves it sees it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, Block, Row } from '../src/definition.js';
import { aboutOf, contextOf, requestOf } from '../src/form.js';
import { LANGUAGES } from '../src/App.js';
import { SCREENS } from '../src/screens/index.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { Answer } from '../src/ui/Answer.js';
import { ChangeView } from '../src/ui/ChangeView.js';
import { documentOf, troubleWith } from '../src/ui/FieldInput.js';
import { Figures } from '../src/ui/Pictures.js';
import { show, tagsOf, unreadable } from './helpers.js';

const nothing = (): void => undefined;
const sources = SCREENS.find(({ id }) => id === 'knowledge')?.blocks.find(({ id }) => id === 'sources') as Extract<Block, { kind: 'list' }>;
const actionAt = (id: string): Action => [...(sources.actions ?? []), ...(sources.rowActions ?? [])].find((one) => one.id === id) as Action;
const figure = (id: string, text: string, confirmed = false): Row => ({ id, page: 1, text, certainty: 91, box: [10, 10, 60, 30], confirmed });
const TEXT: Row = {
  source: 'fees', version: 'v1', inUse: false,
  items: [{ number: 1, heading: '', text: 'Gold card; 300 SAR\nLate fee […] SAR, 3000 points', place: { kind: 'page', number: 1 }, certainty: 91 }, { number: 2, heading: '', text: 'Typed text says 300', place: { kind: 'page', number: 2 }, certainty: null }],
  scanned: { pages: [1], notRead: [3], figures: 2, open: 1, struck: 1, marks: { pages: [{ page: 1, width: 1000, height: 500 }], figures: [figure('1-0-1', '300'), figure('1-2-0', '15%', true)], gaps: [{ page: 1, box: [0, 40, 50, 60], figure: true }] } },
};
const bare = (html: string): string => html.replaceAll('<!-- -->', '');

test('whoever reads such a text is told that figures can be missing altogether, and sees every figure and every gap marked', () => {
  for (const locale of ['en', 'ar'] as const) {
    const html = bare(show(<Answer action={actionAt('read')} answer={TEXT} />, locale));
    for (const said of ['u.fromPictures', 'u.figuresMissing', 'u.readFromPicture', 'u.pagesNotRead', 'u.figuresStruck'] as const) assert.ok(html.includes(LANGUAGES[locale].texts[said]), said);
    assert.deepEqual(unreadable(html), []);
  }
  const html = bare(show(<Answer action={actionAt('read')} answer={TEXT} />));
  assert.match(html, /under a stamp or a fold, or cut off by the edge of the paper/);
  assert.ok(html.includes('<mark class="figure">300</mark> SAR') && html.includes('<mark class="gap">[…]</mark>'));
  assert.ok(html.includes('3000 points') && html.includes('<p dir="auto">Typed text says 300</p>'), 'what only looks like one, or was typed, is not marked');
  assert.match(html, /not compared yet|Figures nobody has compared yet: 1/);
  assert.match(html, /Certainty: 91%/);
  assert.equal(tagsOf(html, 'img').length, 0);
  assert.doesNotMatch(bare(show(<Answer action={actionAt('read')} answer={{ ...TEXT, scanned: null }} />)), /<mark|stamp/);
});

test('each figure is compared by itself: nothing is chosen beforehand, and only what was looked at is sent, as it was seen', () => {
  const action = actionAt('compare');
  const context = contextOf({ id: 'fees', waits: true }, TEXT);
  const html = bare(show(<ActionForm action={action} context={context} columns={[]} busy={false} problem={undefined} checked={undefined} onStep={nothing} onCancel={nothing} />));
  assert.equal(tagsOf(html, 'input').length, 3, 'two answers for an open figure, one for a compared one');
  assert.doesNotMatch(html, /checked=""/);
  assert.deepEqual(unreadable(html), []);
  assert.ok(html.includes('<strong>300</strong>') && html.includes('Somebody has compared it already.'));
  assert.deepEqual(aboutOf(action, context, [], undefined).rest, TEXT, 'the text stands above');
  assert.deepEqual(requestOf(action, { figures: '' }, context), { mistakes: { figures: 'e.required' } });
  const typed = { figures: JSON.stringify({ '1-0-1': { text: '300', is: 'right' }, '1-2-0': { text: '15%', is: 'wrong' } }) };
  assert.deepEqual(requestOf(action, typed, context), { path: '/knowledge/sources/fees/figures', input: { version: 'v1', right: { '1-0-1': '300' }, wrong: { '1-2-0': '15%' } } });
  assert.match(show(<Figures name="figures" first={TEXT} typed="" mistake="e.required" onType={nothing} />), /Say of at least one figure/);
});

test('its use is not offered while a figure is open, and pictures are offered only where they are read', () => {
  const offered = (row: Row): string[] => (sources.rowActions ?? []).filter(({ when }) => when === undefined || when(row)).map(({ id }) => id);
  const row = (open: number): Row => ({ id: 'fees', state: 'waits_for_approval', waits: true, inUse: false, address: null, figuresOpen: open, pictures: true, waiting: { scanned: { file: 'f', figures: 2, open } } });
  assert.ok(offered(row(1)).includes('compare') && !offered(row(1)).includes('use'));
  assert.ok(offered(row(0)).includes('use') && offered(row(0)).includes('original') && offered(row(0)).includes('next-file-or-picture'));
  const typed: Row = { id: 'terms', state: 'waits_for_approval', waits: true, inUse: false, address: null, figuresOpen: 0, pictures: false, waiting: {} };
  assert.ok(offered(typed).includes('use') && offered(typed).includes('next-file'));
  for (const id of ['compare', 'original', 'next-file-or-picture']) assert.ok(!offered(typed).includes(id), id);
  assert.deepEqual([true, false].map((pictures) => (sources.actions ?? []).filter(({ id, when }) => id.startsWith('add-file') && when?.({ pictures })).map(({ id }) => id)), [['add-file-or-picture'], ['add-file']]);
  const said = (name: string, size = 10) => troubleWith({ name, size }, true);
  assert.deepEqual([said('a.png'), said('a.JPEG'), said('a.webp'), said('a.tif'), said('a.png', 0), said('a.jpg', 5_000_000), said('a.doc')], [undefined, undefined, 'e.filePictureOther', 'e.filePictureOther', 'e.fileEmpty', 'e.fileLarge', 'e.fileOther']);
});

test('a picture goes as its bytes', async () => {
  assert.equal(await documentOf({ name: 'a.PNG', arrayBuffer: async () => Uint8Array.of(0, 255, 1).buffer }), JSON.stringify({ name: 'a.PNG', data: 'AP8B' }));
});

test('whoever decides on the change is shown the pictures and not only what was read of them', () => {
  const answer: Row = { change: { kind: 'knowledge.source.use', status: 'pending' }, content: { current: null, wanted: { text: ['x'], readFromPictures: { source: 'fees', version: 'v1', pages: [1] } } } };
  assert.ok(show(<ChangeView answer={answer} />).includes(LANGUAGES.en.texts['u.loading']), 'they are asked for');
});
