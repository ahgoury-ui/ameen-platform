import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { Formats, builtIn } from '../src/formats/excel/numbers.js';
import { extractFile } from '../src/reading/read.js';
import { NS, columnName, formatted, xlsx, type SheetMade } from './make-office.js';
import { reasonIs } from './reason.js';

const read = async (sheets: readonly SheetMade[], options: Parameters<typeof xlsx>[1] = {}): Promise<Extracted> => extractFile(xlsx(sheets, options), 'xlsx', 300_000);
const linesOf = async (...given: Parameters<typeof read>): Promise<string[]> => (await read(...given)).blocks.map(({ text }) => text);

test('each sheet is a place, its rows say the names of their columns', async () => {
  const { blocks } = await read([
    { name: 'Card fees', rows: [['All fees are for one month.'], [], ['Card', 'Fee', 'Limit'], ['Blue', 25, 5000], ['Green', 40, undefined], [], ['Fees may change.']] },
    { name: 'Sheet2', rows: [['Loose', 'words', 'only']] },
    { name: 'أوقات العمل', rows: [['اليوم', 'من', 'إلى'], ['الاثنين', '٩:٠٠', '١٧:٠٠']] },
  ]);
  assert.deepEqual(blocks.map(({ level, text, place }) => [level, text, place?.number, place?.name]), [
    [1, 'Card fees', 1, 'Card fees'], [undefined, 'All fees are for one month.', 1, 'Card fees'], [undefined, 'Card: Blue; Fee: 25; Limit: 5000', 1, 'Card fees'], [undefined, 'Card: Green; Fee: 40', 1, 'Card fees'], [undefined, 'Fees may change.', 1, 'Card fees'],
    [undefined, 'Loose; words; only', 2, 'Sheet2'],
    [1, 'أوقات العمل', 3, 'أوقات العمل'], [undefined, 'اليوم: الاثنين; من: ٩:٠٠; إلى: ١٧:٠٠', 3, 'أوقات العمل'],
  ]);
});

test('a number is written as the sheet shows it', () => {
  const formats = new Formats(false);
  const shown: readonly (readonly [number, string, string])[] = [
    [0.1 + 0.2, 'General', '0.3'], [1234567.891, '#,##0.00', '1,234,567.89'], [1.005, '0.00', '1.01'], [0.075, '0.0%', '7.5%'], [0.5, '0%', '50%'], [25, '"SAR" 0.00', 'SAR 25.00'], [25, '[$SAR-409] #,##0', 'SAR 25'], [25, '0\\ "per month"', '25 per month'], [-5, '#,##0;(#,##0)', '(5)'], [-5, '0', '-5'], [-5, '0;[Red]-0', '-5'],
    [7, '00000', '00007'], [1500000, '0.0,,"M"', '1.5M'], [2.5, '0.##', '2.5'], [2, '0.##', '2'], [0, '0;-0;"none"', 'none'], [3, ';;;', ''], [3, '"Included"', 'Included'], [12, '[<100]0;0.0', '12'], [1234, '0.00E+00', '1234'], [0.5, '# ?/?', '0.5'],
    [46023, 'dd/mm/yyyy', '2026-01-01'], [46023, 'm/d/yy', '2026-01-01'], [46023.375, 'yyyy-mm-dd h:mm', '2026-01-01 09:00'], [0.75, 'h:mm AM/PM', '18:00'], [1.5, '[h]:mm', '36:00'], [1, 'd mmm yyyy', '1900-01-01'], [61, 'd mmm yyyy', '1900-03-01'], [46023, '[$-F800]dddd, mmmm dd, yyyy', '2026-01-01'], [-3, 'yyyy', '-3'], [46023, builtIn(14), '2026-01-01'], [5, builtIn(999), '5'], [5, '"x', 'x'],
  ];
  for (const [value, format, text] of shown) assert.equal(formats.number(value, format), text, `${value} as ${format}`);
  assert.equal(new Formats(true).number(0, 'yyyy-mm-dd'), '1904-01-01');
  assert.equal(formats.text('a', '0;0;0;"~"@'), '~a');
  assert.equal(formats.text('a', ';;;'), '');
});

test('results of formulas are taken as they are saved, and nothing is calculated or fetched', async () => {
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['Total', '<c r="@"><f>SUM(1,2)</f><v>7</v></c>'], ['Text', '<c r="@" t="str"><f>[1]Sheet1!A1</f><v>from elsewhere</v></c>'], ['Yes', '<c r="@" t="b"><v>1</v></c>'], ['No', '<c r="@" t="e"><v>#REF!</v></c>']] }]), ['Total; 7', 'Text; from elsewhere', 'Yes; TRUE', 'No; #REF!']);
  await assert.rejects(async () => read([{ name: 'A', rows: [['Total', '<c r="@"><f>SUM(1,2)</f></c>']] }]), reasonIs('not_calculated'));
});

test('texts of the workbook are taken by their number, and those no cell names are not', async () => {
  const shared = '<si><r><t>Blue </t></r><r><t>card</t></r><rPh sb="0" eb="1"><t>SECRET</t></rPh></si><si><t>SECRET</t></si>';
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['<c r="@" t="s"><v>0</v></c>']] }], { shared }), ['Blue card']);
  for (const value of ['7', '-1', 'x', '']) await assert.rejects(async () => read([{ name: 'Sheet1', rows: [['x', `<c r="@" t="s"><v>${value}</v></c>`]] }], { shared }).then(({ blocks }) => assert.ok(value === '' && blocks.length === 0)), value === '' ? undefined : reasonIs('malformed'));
});

const visible = { name: 'Seen', rows: [['Before', 1]] };
const styles = '<fonts><font/><font><color rgb="FFFFFFFF"/></font><font><sz val="1"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF003366"/></patternFill></fill></fills><cellXfs><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="0"/><xf numFmtId="0" fontId="2" fillId="0"/><xf numFmtId="0" fontId="1" fillId="1"/></cellXfs>';
const styled = (style: number, text: string): string => `<c r="@" t="inlineStr" s="${style}"><is><t>${text}</t></is></c>`;
const HIDDEN: Readonly<Record<string, SheetMade>> = {
  'a hidden sheet': { name: 'SECRET', rows: [['SECRET']], state: 'hidden' }, 'a sheet nobody can bring back': { name: 'SECRET', rows: [['SECRET']], state: 'veryHidden' },
  'a hidden row': { name: 'A', rows: [['a', 'b'], ['SECRET'], ['c', 'd']], rowSays: { 2: 'hidden="1"' } }, 'a row without height': { name: 'A', rows: [['a', 'b'], ['SECRET']], rowSays: { 2: 'ht="0" customHeight="1"' } }, 'rows hidden by default': { name: 'A', rows: [['a', 'b'], ['SECRET']], before: '<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/>', rowSays: { 1: 'hidden="0"' } },
  'a hidden column': { name: 'A', rows: [['a', 'SECRET', 'b']], before: '<cols><col min="2" max="2" hidden="1"/></cols>' }, 'a column without width': { name: 'A', rows: [['a', 'SECRET', 'b']], before: '<cols><col min="2" max="3" width="0"/></cols>' },
  'white letters': { name: 'A', rows: [['a', styled(1, 'SECRET')]] }, 'tiny letters': { name: 'A', rows: [['a', styled(2, 'SECRET')]] },
};
for (const [what, sheet] of Object.entries(HIDDEN)) {
  test(`what a sheet does not show is left out and counted: ${what}`, async () => {
    const { blocks, hiddenParts } = await read([visible, sheet], { styles });
    assert.ok(!JSON.stringify(blocks).includes('SECRET') && blocks[1]?.text === 'Before; 1', JSON.stringify(blocks));
    assert.equal(hiddenParts, what === 'a column without width' ? 2 : 1);
  });
}

test('a value in a format that shows nothing is left out, white on dark is not', async () => {
  const { blocks, hiddenParts } = await read([{ name: 'Sheet1', rows: [['a', formatted(77, 1)]] }], { formats: [';;;'] });
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts], [['a'], 1]);
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['a', styled(3, 'white')]] }], { styles }), ['a; white']);
});

test('merged cells are said in each row they go over, and names over several columns with the names below them', async () => {
  const rows = [['Room', 'Price', undefined], [undefined, 'Weekday', 'Weekend'], ['Garden', 20, 30], ['Sea', 40, 50]];
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows, behind: '<mergeCells><mergeCell ref="B1:C1"/><mergeCell ref="A1:A2"/></mergeCells>' }]), ['Room: Garden; Price Weekday: 20; Price Weekend: 30', 'Room: Sea; Price Weekday: 40; Price Weekend: 50']);
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['Room', 'Day', 'Price'], ['Garden', 'Monday', 20], [undefined, 'Friday', 30]], behind: '<mergeCells><mergeCell ref="A2:A3"/></mergeCells>' }]), ['Room: Garden; Day: Monday; Price: 20', 'Room: Garden; Day: Friday; Price: 30']);
});

test('comments and what a sheet draws are counted', async () => {
  const { hiddenParts, pictures } = await read([{ name: 'A', rows: [['x', 1]] }], { more: [{ name: 'xl/worksheets/_rels/sheet1.xml.rels', content: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="a" Type="x/comments" Target="../comments1.xml"/><Relationship Id="b" Type="x/hyperlink" Target="http://nowhere.example" TargetMode="External"/><Relationship Id="c" Type="x/drawing" Target="../drawings/drawing1.xml"/></Relationships>' }, { name: 'xl/drawings/drawing1.xml', content: '<d xmlns="u"><txBody>SECRET</txBody></d>' }, { name: 'xl/comments1.xml', content: `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ${NS}><commentList><comment ref="A1"><text><t>SECRET</t></text></comment></commentList></comments>` }, { name: 'xl/charts/chart1.xml', content: '<a/>' }] });
  assert.deepEqual([hiddenParts, pictures], [1, 2]);
});

test('sheets made to be too much are refused', async () => {
  await assert.rejects(async () => read([{ name: 'A', rows: [Array.from({ length: 16_384 }, (_, index) => index), [1]] }]), reasonIs('malformed'));
  await assert.rejects(async () => read([{ name: 'A', xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${'<row><c><v>1</v></c></row>'.repeat(400_001)}</sheetData></worksheet>` }]), reasonIs('too_large'));
  const cells = (one: string): SheetMade => ({ name: 'A', xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${one}</sheetData></worksheet>` });
  for (const one of ['<row r="2"/><row r="1"/>', '<row r="1"><c r="B1"><v>1</v></c><c r="A1"><v>1</v></c></row>', '<row r="1"><c r="A2"><v>1</v></c></row>', '<row r="1"><c r="AAAA1"><v>1</v></c></row>', '<row r="0"/>', '<row r="1"><c r="A1"><v>NaN</v></c></row>', '<c/>']) await assert.rejects(async () => read([cells(one)]), reasonIs('malformed'), one);
});

test('a million texts in the workbook are read in a moment, and a value merged over a whole column is said only where there are rows', { timeout: 60_000 }, async () => {
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['x', 1], [undefined, 2]], behind: '<mergeCells><mergeCell ref="A1:A1048576"/></mergeCells>' }], { shared: '<si><t>a</t></si>'.repeat(1_000_000) }), ['x; 1', 'x; 2']);
  assert.equal(columnName(16_383), 'XFD');
});
