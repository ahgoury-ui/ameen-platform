/** @jsxRuntime automatic */
/** What is too long for its place is cut in its own direction: only what is written as JSON or as a code is shown as one. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Column, Json } from '../src/definition.js';
import { Value } from '../src/ui/parts.js';
import { show } from './helpers.js';

const PROSE = 'متى يصل طلبي وماذا أفعل إن تأخر عن الموعد الذي قيل لي عند الشراء من المتجر؟ '.repeat(3);
const summaryOf = (value: Json, as: Column['show']): string =>
  /<summary[^>]*>(.*?)<\/summary>/.exec(show(<Value row={{ it: value }} column={{ label: 'l.text', path: 'it', ...(as === undefined ? {} : { show: as }) }} />, 'ar'))?.[1] ?? 'nothing was cut';

test('a long text, list of texts or title in several languages is prose, and JSON and codes are code', () => {
  for (const [value, as] of [[PROSE, undefined], [[PROSE, PROSE], 'list'], [{ en: 'x', ar: PROSE }, 'title']] as const) {
    const summary = summaryOf(value, as);
    assert.doesNotMatch(summary, /<code|nothing was cut/, as);
    assert.match(summary, /متى يصل طلبي/);
  }
  const wide = { rule: 'x'.repeat(120) };
  for (const [value, as] of [[wide, undefined], [wide, 'code'], ['x'.repeat(120), 'code'], [[wide], 'list'], [wide, 'list'], [[wide], 'title']] as const) assert.match(summaryOf(value, as), /^<code dir="ltr">/, `${JSON.stringify(value).slice(0, 20)} ${as}`);
});
