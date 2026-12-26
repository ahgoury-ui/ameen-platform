/** Texts that were written to be slow to read, for the test of each reader and for that of the process they run in. */
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import type { TextFormat as Format } from '../src/extract/index.js';

export const FULL = DEFAULT_KNOWLEDGE_LIMITS.maxDocumentCharacters;
export type Build = (length: number) => string;
export const filled = (start: string, part: string, end = ''): Build => (length) => start + part.repeat(Math.floor((length - start.length - end.length) / part.length)) + end;
/** Half of it one thing and half of it another: what is long and what repeats it. */
export const both = (start: string, first: string, middle: string, second: string, end = ''): Build => (length) => filled(start, first, middle)(length / 2) + filled('', second, end)(length / 2);
const each = (parts: readonly string[], build: (part: string) => Build): (readonly [string, Build])[] => parts.map((part) => [JSON.stringify(part), build(part)]);

const SHEETS = ['"\\', "'\\", '"a ', '"\n', 'url(', 'url( ', 'url("', 'url(\\', '/*', '/*/', '<!--', '\\', 'a{', 'a{}', '@media x{}', '@import ', '::a(', '::-webkit-a(', '.a', 'a,'];
export const CASES: Readonly<Record<string, readonly [Format, readonly (readonly [string, Build])[]]>> = {
  'a style sheet': ['html', [
    ...each(SHEETS, (part) => filled('<style>', part, '{display:none}</style><p class=x>seen')),
    ...each(['1', 'a', 'a(', '1px '], (part) => filled('<style>.x{left:', part, ';}</style><p class=x>seen')), ...each(['a', 'a('], (part) => filled('<style>.x{transform:', part, ';}</style><p class=x>seen')),
    ['a long ground of many letters', both('<style>.x{background:rgb(', '1 ', ');', 'color:#123;', '}</style><p>seen')], ['a rule for many with many blocks', both('<style>', '.a,', '.b{', '@media x{display:none}', '}</style><p>seen')],
    ['a rule of many classes for many elements', both('<style>.x', '.a', '{display:none}</style>', '<p class="a x">a')],
    ['many rules and many classes', (length) => `<style>${Array.from({ length: length / 60 }, (_, n) => `.c${n}.z{display:none}`).join('')}</style>${`<p class="${Array.from({ length: 1200 }, (_, n) => `c${n}`).join(' ')}">a`.repeat(length / 2 / 7000)}`],
  ]],
  'a table': ['html', [
    ['names with figures over many rows', (length) => `<table><tr>${'<th>Fee 2026 in all'.repeat(150)}${`<tr>${'<td>1'.repeat(150)}`.repeat((length - 3000) / 760)}`],
    ['bold rows only', (length) => `<table>${`<tr>${'<td><b>Fee 2</b>'.repeat(50)}`.repeat(length / 810)}`], ['a name that is very long', both('<table><tr><th>', 'fee 2 ', '<th>B', '<tr><td>1<td>2')],
    ['cells that go over all', filled('<table>', '<tr><td colspan=1000000 rowspan=1000000>1')], ['cells that go down', filled('<table>', '<td rowspan=60000>1<tr>')],
    ['a long text over many rows', both('<table><tr><th>A<th>B<tr><td rowspan=60000>', 'word ', '<td>1', '<tr><td>2')], ['many tables', filled('', '<table><tr><th>A<th>B<tr><td>1<td>2</table>')],
  ]],
  'raised signs': ['html', [['many', filled('<p>1', '<sup>2</sup>')], ['many beside words', filled('<p>1', 'a<sup>2</sup> 3<sub>b</sub>')], ['many in Markdown', filled('<p>', '1<sup> </sup>')]]],
  'a tag': ['html', [
    ...each(['<', '</', '<a "', '<a b="', '<a =', '<!--', '<!', '<script>', '<script><!--', '<svg>', '<style></style>', '</b>', '<p><b>', '<td>', '<table><tr><td>a</table>', '<title></title>', '&#', '&a'], (part) => filled('<p>seen', part)),
    ...each(['left:', 'transform:', 'font:'], (name) => (length) => `<p style="${name}${'1'.repeat(3900)}">a`.repeat(length / 3930)), ['many colours', (length) => `<p style="${'color:#333;'.repeat(350)}">a`.repeat(length / 3870)],
    ['ends that do not reach', filled(`<table><tr><td><table>${'<div>'.repeat(100)}`, '</td>', 'seen')],
    ['a row that heads many', both('<table><tr><th>A<th>B<tr><td colspan=2>', 'word ', '</td>', '<tr><td>1<td>2')], ['a long name of a column', both('<table><tr><th>', 'word ', '<th>B', '<tr><td>1<td>2')], ['a long item above many', both('<p>x<ul><li>', 'word. ', '<ul>', '<li>a')],
  ]],
  'signs and sentences': ['text', each(['\u0301\u0323', '\u0301\u200b\u0323\u200b', '\u200b', 'a.', '. ', 'لا ', 'It. ', ' ', '\n'], (part) => filled('seen ', part))],
  Markdown: ['markdown', [
    ...each(['[', '[](', '[a](b "', '![', '*', '`', '\\', '|', '-|', '- - ', '#', '>', '- a\n', '|-', '<a ', '***', '[a]:'], (part) => filled('seen\n\n', part)),
    ['a long name of a column', both('|', 'word ', '| b |\n|---|---|\n', '| 1 | 2 |\n')], ['a long item above many', both('x\n\n- ', 'word. ', '\n', '  - a\n')],
  ]],
  CSV: ['csv', [...each(['"', '"a', ' "', 'a"', ';', '"a" "b"'], (part) => filled('a;b\n', part)), ['a long blank before quotes', both('a;b\n', ' ', 'x', 'x"')], ['a long name of a column', both('', 'word ', ';b\n', '1;2\n')], ['names with figures over many rows', (length) => `${'Fee 2026;'.repeat(150)}\n${`${'1;'.repeat(150)}\n`.repeat((length - 1400) / 301)}`], ['a long name over empty fields', both('b;', 'word ', '\n', '1;\n')]]],
  JSON: ['json', [
    ['a long name above many', both('{"', 'k ', '":[', '{"a":1},', '{"a":1}]}')], ['depth', (length) => '['.repeat(length / 2) + ']'.repeat(length / 2)], ['lists', filled('[', '[1],', '[1]]')], ['a name of capitals', filled('{"', 'aB', '":1}')], ['quotes', filled('["', '\\"', '"]')],
  ]],
};
