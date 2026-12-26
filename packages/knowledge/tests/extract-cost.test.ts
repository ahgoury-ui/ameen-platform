/**
 * What it costs to read a document that was written to be slow. Anybody whose page a tenant names
 * can write one, so each reader gets the longest text it takes, built to make it go back: starts
 * without an end, escapes, repeated beginnings, deep nesting, one endless line. A text eight times
 * as long may take about eight times as long. Work that grows with the square takes 64 times.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_PASSAGE, passagesOf } from '../src/chunk.js';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { MOST_READ } from '../src/extract/sheets.js';
import { extract, type TextFormat as Format } from '../src/extract/index.js';

const FULL = DEFAULT_KNOWLEDGE_LIMITS.maxDocumentCharacters;
type Build = (length: number) => string;
const filled = (start: string, part: string, end = ''): Build => (length) => start + part.repeat(Math.floor((length - start.length - end.length) / part.length)) + end;
/** Half of it one thing and half of it another: what is long and what repeats it. */
const both = (start: string, first: string, middle: string, second: string, end = ''): Build => (length) => filled(start, first, middle)(length / 2) + filled('', second, end)(length / 2);
const each = (parts: readonly string[], build: (part: string) => Build): (readonly [string, Build])[] => parts.map((part) => [JSON.stringify(part), build(part)]);

const SHEETS = ['"\\', "'\\", '"a ', '"\n', 'url(', 'url( ', 'url("', 'url(\\', '/*', '/*/', '<!--', '\\', 'a{', 'a{}', '@media x{}', '@import ', '::a(', '::-webkit-a(', '.a', 'a,'];
const CASES: Readonly<Record<string, readonly [Format, readonly (readonly [string, Build])[]]>> = {
  'a style sheet': ['html', [
    ...each(SHEETS, (part) => filled('<style>', part, '{display:none}</style><p class=x>seen')),
    ...each(['1', 'a', 'a(', '1px '], (part) => filled('<style>.x{left:', part, ';}</style><p class=x>seen')), ...each(['a', 'a('], (part) => filled('<style>.x{transform:', part, ';}</style><p class=x>seen')),
    ['a long ground of many letters', both('<style>.x{background:rgb(', '1 ', ');', 'color:#123;', '}</style><p>seen')], ['a rule for many with many blocks', both('<style>', '.a,', '.b{', '@media x{display:none}', '}</style><p>seen')],
    ['a rule of many classes for many elements', both('<style>.x', '.a', '{display:none}</style>', '<p class="a x">a')],
    ['many rules and many classes', (length) => `<style>${Array.from({ length: length / 60 }, (_, n) => `.c${n}.z{display:none}`).join('')}</style>${`<p class="${Array.from({ length: 1200 }, (_, n) => `c${n}`).join(' ')}">a`.repeat(length / 2 / 7000)}`],
  ]],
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
  CSV: ['csv', [...each(['"', '"a', ' "', 'a"', ';', '"a" "b"'], (part) => filled('a;b\n', part)), ['a long blank before quotes', both('a;b\n', ' ', 'x', 'x"')], ['a long name of a column', both('', 'word ', ';b\n', '1;2\n')], ['a long name over empty fields', both('b;', 'word ', '\n', '1;\n')]]],
  JSON: ['json', [
    ['a long name above many', both('{"', 'k ', '":[', '{"a":1},', '{"a":1}]}')], ['depth', (length) => '['.repeat(length / 2) + ']'.repeat(length / 2)], ['lists', filled('[', '[1],', '[1]]')], ['a name of capitals', filled('{"', 'aB', '":1}')], ['quotes', filled('["', '\\"', '"]')],
  ]],
};

/** The time to read a text and to cut it. That a document is refused is an answer too. */
async function timeOf(text: string, format: Format): Promise<number> {
  const start = performance.now();
  try {
    // The bound on what is taken from a document would end most of these early.
    const { blocks } = await extract(text, format, { ...DEFAULT_KNOWLEDGE_LIMITS, maxSourceCharacters: FULL });
    passagesOf(blocks.slice(0, 20_000), 100_000);
  } catch (error) {
    assert.equal((error as { code?: string }).code, 'validation_failed', String(error));
  }
  return performance.now() - start;
}

for (const [what, [format, cases]] of Object.entries(CASES)) {
  test(`reading takes time that grows with the length and not with its square: ${what}`, async () => {
    for (const [name, build] of cases) {
      const small = await timeOf(build(FULL / 8), format);
      assert.ok(small < 2500, `${name}: ${small} ms for an eighth`);
      let full = await timeOf(build(FULL), format);
      const most = 24 * small + 400;
      // Other work on this machine may have come in between.
      if (full > most) full = Math.min(full, await timeOf(build(FULL), format));
      assert.ok(full <= most, `${name}: ${small} ms for an eighth, ${full} ms for all`);
    }
  });
}

/** How long a document takes in all, and the longest piece of it in which nothing else could run. */
async function piecesOf(text: string, format: Format, limits: typeof DEFAULT_KNOWLEDGE_LIMITS): Promise<readonly [all: number, longest: number]> {
  const start = performance.now();
  let [last, longest] = [start, 0];
  const stop = (): void => void (longest = Math.max(longest, performance.now() - last));
  const giveWay = async (): Promise<void> => {
    stop();
    await new Promise<void>((done) => setImmediate(done));
    last = performance.now();
  };
  await extract(text, format, limits, giveWay).catch((error: { code?: string }) => assert.equal(error.code, 'validation_failed', String(error)));
  stop();
  return [performance.now() - start, longest];
}

test('a table of very many wide rows that are all but empty takes little time, and never much of it at once', async () => {
  const names = (sign: string, name: string): string => Array.from({ length: 199 }, () => name).join(sign);
  const [plain, marked] = ['word '.repeat(40).trim(), 'e\u0301\u0323'.repeat(66)];
  const cases: readonly (readonly [string, Format, string])[] = [plain, marked].flatMap((name, index) => [
    [`CSV ${index}`, 'csv', filled(`${names(';', name)}\n`, `x${';'.repeat(198)}\n`)(FULL)],
    [`Markdown ${index}`, 'markdown', filled(`|${names('|', name)}|\n|${'-|'.repeat(199)}\n`, `|x${'|'.repeat(198)}\n`)(FULL)],
    [`Markdown with every cell filled ${index}`, 'markdown', filled(`|${names('|', name)}|\n|${'-|'.repeat(199)}\n`, `|${'x|'.repeat(199)}\n`)(FULL)],
    [`HTML ${index}`, 'html', filled(`<table><tr>${`<th>${name}</th>`.repeat(199)}</tr>`, `<tr><td>x</td>${'<td></td>'.repeat(198)}</tr>`, '</table>')(FULL)],
  ] as const);
  for (const limits of [DEFAULT_KNOWLEDGE_LIMITS, { ...DEFAULT_KNOWLEDGE_LIMITS, maxSourceCharacters: FULL }]) for (const [name, format, text] of cases) {
    let [all, longest] = await piecesOf(text, format, limits);
    // Other work on this machine may have come in between.
    if (all > 4000 || longest > 400) [all, longest] = (([a, b]) => [Math.min(a, all), Math.min(b, longest)])(await piecesOf(text, format, limits));
    assert.ok(all <= 4000 && longest <= 400, `${name}: ${all} ms in all, ${longest} ms at once`);
  }
});

test('of the sheets of a page only so much is read, other work runs in between, and what was left out is told', async () => {
  const rule = '.x{display:none}';
  let turns = 0;
  const read = async (sheets: string): Promise<readonly [boolean, number]> => {
    const { blocks, unreadStyles } = await extract(`${sheets}<p>seen</p><p class=x>SECRET`, 'html', DEFAULT_KNOWLEDGE_LIMITS, async () => void (turns += 1));
    return [JSON.stringify(blocks).includes('SECRET'), unreadStyles];
  };
  const long = 'a{b:c}'.repeat(MOST_READ / 6 - 10);
  assert.deepEqual(await read(`<style>${long}${rule}</style>`), [false, 0]);
  assert.ok(turns >= 20, `${turns}`);
  assert.deepEqual(await read(`<style>${long}${long}${rule}</style>`), [true, 1]);
  assert.deepEqual(await read(`<style>${long}</style><style>${long}</style><style>${rule}</style>`), [true, 2], 'all sheets together');
  // The names of a rule are gone through for every block within it, and count each time.
  assert.ok((await read(`<style>${'.y,'.repeat(1000)}.y{${'@media all{display:none}'.repeat(1000)}}</style>`))[1] > 0);
});

test('a note with no room left beside a line stays behind its list, and cutting ends', () => {
  const words = (length: number): string => `${'word '.repeat(length / 5).trim()}.`;
  for (const kind of ['item', 'row'] as const) for (const lead of [0, 180, 200, 300, 400]) for (const note of [100, 250, 295]) {
    const line = (text: string) => ({ text, line: { kind, of: 1, lead: lead === 0 ? '' : words(lead).slice(-lead), depth: 0 } });
    const passages = passagesOf([line(`${words(95)}; ${words(900)}`), line(words(500)), { text: words(note) }], 100);
    assert.ok(passages.every(({ text }) => text.length <= MAX_PASSAGE), `${kind} ${lead} ${note}`);
    assert.ok(passages.some(({ text }) => text.endsWith(words(note))), `${kind} ${lead} ${note}`);
  }
});

test('names of columns are said again with every row only up to a limit', async () => {
  const table = `${'a column with quite a long name;'.repeat(20)}\n${`${'1;'.repeat(20)}\n`.repeat(6000)}`;
  await assert.rejects(extract(table, 'csv', DEFAULT_KNOWLEDGE_LIMITS), (error: { details?: { reason?: string } }) => error.details?.reason === 'too_large');
});
