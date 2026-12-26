/** @jsxRuntime automatic */
/** The screen of a tenant's knowledge: what is read before something is asked for, and text of documents that is never more than text. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, Block, Row } from '../src/definition.js';
import { contextOf, requestOf, startsOf } from '../src/form.js';
import { SCREENS } from '../src/screens/index.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { Answer } from '../src/ui/Answer.js';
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
  assert.match(show(<Answer action={actionAt('sources', 'read')} answer={TEXT} />), /not used yet.*holds text that a reader does not see/s);
});

test('a question that is tried shows the approved answer, the passages with their source and age, and that there is nothing', () => {
  const action = actionAt('try', 'try');
  const found = show(<Answer action={action} answer={{ approved: { answer: 'wrap', text: 'Yes.' }, items: [{ number: 1, title: 'Returns', source: 'returns', text: 'Within 21 days.', score: 0.734, enough: true, address: 'https://a.example/', checkedAt: '2027-01-02T03:04:05.000Z' }] }} />);
  for (const words of ['Yes.', 'Returns', 'Within 21 days.', '73%', 'enough for an answer', 'https://a.example/', 'dateTime="2027-01-02T03:04:05.000Z"']) assert.ok(found.includes(words), words);
  assert.match(show(<Answer action={action} answer={{ approved: null, items: [] }} />), /Nothing was found/);
});

test('a file goes with its name, and the terms of a page that nobody changed are sent as they are', () => {
  const add = actionAt('sources', 'add-file');
  const typed = { source: 'hours', title: 'Hours', file: '{"name":"hours.md","content":"We open at nine."}', labels: 'members\n' };
  assert.deepEqual(requestOf(add, typed, {}), { path: '/knowledge/sources', input: { source: 'hours', title: 'Hours', name: 'hours.md', content: 'We open at nine.', labels: ['members'] } });
  assert.deepEqual(requestOf(add, { ...typed, file: '' }, {}), { mistakes: { file: 'e.required' } });
  const row: Row = { id: 'returns', title: 'Returns', address: 'https://a.example/', refreshHours: 24, useChanges: true, locale: 'ar', labels: ['members'], expiresAt: null };
  const change = actionAt('sources', 'next-page');
  assert.deepEqual(requestOf(change, startsOf(change.fields ?? [], contextOf(row)), contextOf(row)), { path: '/knowledge/sources', input: { source: 'returns', replace: true, title: 'Returns', url: 'https://a.example/', refreshHours: 24, useChanges: true, locale: 'ar', labels: ['members'] } });
});
