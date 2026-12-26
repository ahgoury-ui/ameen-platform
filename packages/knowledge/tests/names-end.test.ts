/** Where the names of columns end, what is said of rows without names, and what the file itself says of its tables. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { passagesOf } from '../src/chunk.js';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import type { Extracted } from '../src/extract/blocks.js';
import { NAMING } from '../src/extract/heads.js';
import { extract } from '../src/extract/index.js';
import { extractFile } from '../src/reading/read.js';
import { bolded, cell, docx, listed, para, pptx, run, slideTable, table, xlsx } from './make-office.js';
import { line, pdf } from './make-pdf.js';
import { reasonIs } from './reason.js';

/** One text for each cell of a row; `bold`: which rows are in bold letters, by their number. */
interface Rows {
  readonly rows: readonly (readonly string[])[];
  readonly bold: readonly number[];
}
const html = ({ rows, bold }: Rows): string => `<table>${rows.map((cells, at) => `<tr>${cells.map((text) => `<td>${bold.includes(at) ? `<b>${text}</b>` : text}</td>`).join('')}</tr>`).join('')}</table>`;
const word = ({ rows, bold }: Rows): Uint8Array<ArrayBuffer> => docx(table(rows.map((cells, at) => cells.map((text) => cell(para(run(text, bold.includes(at) ? '<w:b/>' : '')))))));
const excel = ({ rows, bold }: Rows): Uint8Array<ArrayBuffer> => xlsx([{ name: 'Sheet1', rows: rows.map((cells, at) => cells.map((text) => (bold.includes(at) ? bolded(text) : text === '' ? undefined : text))) }]);
const slide = ({ rows, bold }: Rows): Uint8Array<ArrayBuffer> => pptx([{ shapes: slideTable(rows.map((cells, at) => cells.map((text) => `<a:tc><a:txBody><a:p><a:r><a:rPr${bold.includes(at) ? ' b="1"' : ''}/><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`))) }]);
const page = ({ rows, bold }: Rows): Uint8Array<ArrayBuffer> => pdf([rows.map((cells, at) => cells.map((text, column) => (text === '' ? '' : line([60, 220, 380, 480][column] as number, 700 - 20 * at, text, 11, bold.includes(at)))).join('')).join('')]);
const READ: Readonly<Record<string, (made: Rows) => Promise<Extracted>>> = {
  HTML: (made) => extract(html(made), 'html', DEFAULT_KNOWLEDGE_LIMITS),
  Word: (made) => extractFile(word(made), 'docx', 300_000),
  Excel: (made) => extractFile(excel(made), 'xlsx', 300_000),
  PowerPoint: (made) => extractFile(slide(made), 'pptx', 300_000),
  PDF: (made) => extractFile(page(made), 'pdf', 300_000),
};
const csv = (rows: readonly (readonly string[])[]): Promise<Extracted> => extract(rows.map((cells) => cells.join(';')).join('\n'), 'csv', DEFAULT_KNOWLEDGE_LIMITS);
const linesOf = ({ blocks }: Extracted): string[] => blocks.map(({ text }) => text);

const NAMES = ['Account', 'Monthly fee', 'Annual fee'];
const FIRST = [NAMES, ['Basic', '15', '150'], ['Plus', '25', '250']];
const SECOND: Readonly<Record<string, readonly (readonly string[])[]>> = {
  amounts: [['Deposit amount', 'SAR 10,000', 'SAR 50,000'], ['12 months', '3%', '4%']],
  'bare numbers': [['Years', '1', '2'], ['Rate', '3', '4']],
  years: [['Plan', '2025', '2026'], ['Rate', '30', '40']],
  words: [['Feature', 'Free', 'Unlimited'], ['Transfers', '5', '50']],
};
for (const [what, rows] of Object.entries(SECOND)) for (const [format, read] of Object.entries(READ)) {
  test(`a second row of names made of ${what} ends the names above it: ${format}`, async () => {
    const said = await read({ rows: [...FIRST, ...rows], bold: [0, 3] });
    assert.deepEqual(linesOf(said), ['Account: Basic; Monthly fee: 15; Annual fee: 150', 'Account: Plus; Monthly fee: 25; Annual fee: 250', ...rows.map((cells) => cells.join('; '))]);
    assert.ok(said.unreadStyles > 0, 'an approver is told');
  });
}

test('where nothing marks a row, another kind of value or one form in all columns ends the names', async () => {
  const first = [NAMES, ['Basic', 'SAR 15', 'SAR 150'], ['Plus', 'SAR 25', 'SAR 250']];
  const ends = async (...rows: string[][]): Promise<boolean> => {
    const said = await csv([...first, ...rows]);
    assert.equal(said.unreadStyles > 0, linesOf(said).at(-1) === rows.at(-1)?.join('; '));
    return said.unreadStyles > 0;
  };
  assert.equal(await ends(['Gold', 'SAR 35', 'SAR 350']), false);
  assert.equal(await ends(['Gold', '-', 'SAR 350']), false, 'a dash is no value');
  assert.equal(await ends(['Deposit', 'SAR 10,000', 'SAR 50,000'], ['12 months', '3%', '4%']), true, 'one form in all columns, and a percentage below amounts');
  assert.equal(await ends(['12 months', '3%', '4%']), true);
  assert.equal(await ends(['Feature', 'Free', 'Unlimited'], ['Transfers', '5', '50']), true, 'words below amounts');
  assert.equal(await ends(['Plan', '2025', '2026'], ['Rate', '3', '40']), true, 'years');
  assert.equal(await ends(['From', '01/02/2026', '01/03/2026']), true, 'dates');
});

test('where names end, those a value was told with are not said once more, as if they named what follows', async () => {
  const rows = [['Card', 'Annual fee', 'Cash fee', 'Notes'], ['Classic', '100', '45', ''], ['Gold', '300', '45', ''], ['Loans', '1 year', '3 years', ''], ['Personal', '500', '900', '']];
  for (const [format, bold] of [['Excel', [0]], ['Word', [0, 3]]] as const) {
    const said = linesOf(await (READ[format] as (typeof READ)[string])({ rows, bold }));
    assert.deepEqual(said.slice(2, 4), ['Notes', 'Loans; 1 year; 3 years'], format);
    assert.equal(said.filter((text) => text.includes('Annual fee')).length, 2, format);
  }
});

test('a cell in bold letters among others that are not ends the names, a column that has always been bold does not', async () => {
  const cells = (rows: readonly (readonly string[])[]): Promise<Extracted> => extract(`<table>${rows.map((row, at) => `<tr>${row.map((text) => `<${at === 0 ? 'th' : 'td'}>${text}`).join('')}</tr>`).join('')}</table>`, 'html', DEFAULT_KNOWLEDGE_LIMITS);
  assert.deepEqual(linesOf(await cells([NAMES, ['Basic', '15', '<b>150</b>'], ['Plus', '25', '<b>250</b>']])).at(-1), 'Account: Plus; Monthly fee: 25; Annual fee: 250');
  assert.deepEqual(linesOf(await cells([NAMES, ['Basic', '15', '150'], ['Plus', '25', '<b>250</b>']])).at(-1), 'Plus; 25; 250');
});

test('an empty cell in a row without names is a dash, and the line that says what the columns are goes along with each row', async () => {
  const rows = [['Room', 'Single', 'Double', 'Triple'], ...Array.from({ length: 30 }, (_, at) => [`Type ${at}`, String(300 + at), at % 2 === 0 ? '' : String(500 + at), String(700 + at)])];
  const { blocks, unreadStyles } = await (READ['Word'] as (typeof READ)[string])({ rows, bold: [] });
  assert.deepEqual([blocks.slice(0, 3).map(({ text }) => text), unreadStyles], [['Room; Single; Double; Triple', 'Type 0; 300; –; 700', 'Type 1; 301; 501; 701'], 1]);
  const passages = passagesOf(blocks, 100).map(({ text }) => text).filter((text) => /Type \d/.test(text));
  assert.ok(passages.length > 1);
  for (const text of passages) assert.match(text, /^Room; Single; Double; Triple\n|^(?:- )?Room; Single; Double; Triple$/m);
  // Where a title stands between the rows, the line is not said to be of those below it.
  const parted = await (READ['Word'] as (typeof READ)[string])({ rows: [...rows, ['Halls', '', '', ''], ['Large', '900', '', '1000']], bold: [] });
  assert.equal(parted.blocks.at(-1)?.line?.lead, '');
});

test('a label in the middle of its group in a PDF is not said to be of the row it stands in', async () => {
  const at = (x: number, down: number, text: string, bold = false): string => (text === '' ? '' : line(x, 700 - 18 * down, text, 11, bold));
  const row = (down: number, cells: readonly string[], bold = false): string => cells.map((text, column) => at([60, 180, 320, 440][column] as number, down, text, bold)).join('');
  const { blocks, unreadStyles } = await extractFile(pdf([row(0, ['Region', 'Weight', 'Box', 'Bag'], true) + row(1, ['', 'to 1 kg', '10', '30']) + row(2, ['Central', 'to 5 kg', '20', '40']) + row(3, ['', 'to 9 kg', '21', '41']) + row(4, ['', 'to 1 kg', '12', '32']) + row(5, ['Southern', 'to 5 kg', '22', '44']) + row(6, ['', 'to 9 kg', '23', '45'])]), 'pdf', 300_000);
  assert.deepEqual(blocks.map(({ text }) => text), ['Region; Weight; Box; Bag', '–; to 1 kg; 10; 30', '–; to 5 kg; 20; 40', '–; to 9 kg; 21; 41', '–; to 1 kg; 12; 32', '–; to 5 kg; 22; 44', '–; to 9 kg; 23; 45', 'Central; Southern']);
  assert.ok(unreadStyles > 0);
});

test('a place in a PDF that nobody can be certain of is not said', async () => {
  // Another table begins on the next page, or this one goes on with an empty column.
  const { blocks } = await extractFile(pdf([[['Room', 'Single', 'Double', 'Triple'], ['Garden', '300', '500', '700']].map((cells, at) => cells.map((text, column) => line([60, 180, 320, 440][column] as number, 700 - 20 * at, text)).join('')).join(''), [['Sea', '400', '900'], ['Pool', '410', '910']].map((cells, at) => cells.map((text, column) => line([60, 180, 440][column] as number, 700 - 20 * at, text)).join('')).join('')]), 'pdf', 300_000);
  assert.deepEqual(blocks.slice(-2).map(({ text }) => text), ['Sea … 400 … 900', 'Pool … 410 … 910']);
});

test('two columns whose unit stands only in their names are told of', async () => {
  for (const [format, read] of Object.entries(READ)) {
    const said = await read({ rows: [['Card', 'Fee (USD)'], ['Blue', '25'], ['Green', '40']], bold: [] });
    if (format === 'PowerPoint') assert.deepEqual([linesOf(said)[0], said.unreadStyles], ['Card: Blue; Fee (USD): 25', 0], 'its first row is marked');
    else assert.deepEqual([linesOf(said)[0], said.unreadStyles > 0], ['Card; Fee (USD)', true], format);
  }
});

/** A sheet with tables that Excel knows as such, in the way XlsxWriter and openpyxl write them. */
const known = (rows: readonly (readonly (string | number | undefined)[])[], tables: readonly string[], rowSays: Readonly<Record<number, string>> = {}): Promise<Extracted> => {
  const { behind, more } = listed(tables);
  return extractFile(xlsx([{ name: 'Sheet1', rows, rowSays, behind }], { more }), 'xlsx', 300_000);
};

test('a table that Excel knows as one has the names it says, up to where it says that it ends', async () => {
  const rows = [['Card', 'Fee', undefined, 'Room', 'Price'], ['Blue', 25, undefined, 'Garden', 300], ['Green', 40, undefined, 'Sea', 400], ['Total', 65], ['Late payment', 10]];
  const said = await known(rows, ['ref="A1:B4" totalsRowCount="1"', 'ref="D1:E3"']);
  assert.deepEqual(linesOf(said), ['Card: Blue; Fee: 25', 'Card: Green; Fee: 40', 'Total; 65', 'Room: Garden; Price: 300', 'Room: Sea; Price: 400', 'Late payment; 10']);
  // Without a row of names it has none, and a row of names that is hidden gives none.
  assert.deepEqual(linesOf(await known([['Blue', 25], ['Green', 40]], ['ref="A1:B2" headerRowCount="0"'])), ['Blue; 25', 'Green; 40']);
  assert.deepEqual(linesOf(await known([['Card', 'Fee'], ['Blue', 25], ['Green', 40]], ['ref="A1:B3"'], { 1: 'hidden="1"' })), ['Blue; 25', 'Green; 40']);
  // Names of figures are names there, because the file says so.
  assert.deepEqual(linesOf(await known([['Deposit', '10,000'], ['1 year', '3%']], ['ref="A1:B2"'])), ['Deposit: 1 year; 10,000: 3%']);
});

test('a table of a sheet that says impossible places is refused', async () => {
  for (const tables of [['ref="A1:B2"', 'ref="B2:C3"'], ['ref="B2:A1"'], ['ref="?"'], ['ref="A1:B2" headerRowCount="7"']]) await assert.rejects(known([['Card', 'Fee'], ['Blue', 25], ['Green', 40]], tables), reasonIs('malformed'));
});

test('names can be limited to those the file marks, in one place', async (t) => {
  t.after(() => void (NAMING.byLooks = true));
  NAMING.byLooks = false;
  const rows = { rows: FIRST, bold: [0] };
  for (const [format, read] of Object.entries(READ)) {
    const [first] = linesOf(await read(rows));
    assert.equal(first, format === 'PowerPoint' ? 'Account: Basic; Monthly fee: 15; Annual fee: 150' : 'Account; Monthly fee; Annual fee', format);
  }
  assert.equal(linesOf(await csv(FIRST))[0], 'Account; Monthly fee; Annual fee');
  const marked = ['Account: Basic; Monthly fee: 15; Annual fee: 150', 'Account: Plus; Monthly fee: 25; Annual fee: 250'];
  assert.deepEqual(linesOf(await extract('| Account | Monthly fee | Annual fee |\n|---|---|---|\n| Basic | 15 | 150 |\n| Plus | 25 | 250 |', 'markdown', DEFAULT_KNOWLEDGE_LIMITS)), marked);
  assert.deepEqual(linesOf(await extract(html(rows).replace(/<td><b>([^<]*)<\/b><\/td>/g, '<th>$1</th>'), 'html', DEFAULT_KNOWLEDGE_LIMITS)), marked);
  assert.deepEqual(linesOf(await extractFile(docx(table(FIRST.map((cells, at) => [...(at === 0 ? ['<w:trPr><w:tblHeader/></w:trPr>'] : []), ...cells]))), 'docx', 300_000)), marked);
  assert.deepEqual(linesOf(await known(FIRST, ['ref="A1:C3"'])), marked);
});
