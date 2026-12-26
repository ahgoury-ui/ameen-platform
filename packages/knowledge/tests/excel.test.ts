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
    { name: 'Card fees', rows: [['All fees are for one month.'], [], ['Card', 'Fee', 'Limit'].map(bold), ['Blue', 25, 5000], ['Green', 40, undefined], [], ['Fees may change.']] },
    { name: 'Sheet2', rows: [['Loose', 'words', 'only']] },
    { name: 'أوقات العمل', rows: [['اليوم', 'من', 'إلى'].map(bold), ['الاثنين', '٩:٠٠', '١٧:٠٠']] },
  ], LOOKS);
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
  for (const value of ['7', '-1', 'x']) await assert.rejects(async () => read([{ name: 'Sheet1', rows: [['x', `<c r="@" t="s"><v>${value}</v></c>`]] }], { shared }), reasonIs('malformed'));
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
  const rows = [[bold('Room'), bold('Price'), undefined], [undefined, bold('Weekday'), bold('Weekend')], ['Garden', 20, 30], ['Sea', 40, 50]];
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows, behind: '<mergeCells><mergeCell ref="B1:C1"/><mergeCell ref="A1:A2"/></mergeCells>' }], LOOKS), ['Room: Garden; Price Weekday: 20; Price Weekend: 30', 'Room: Sea; Price Weekday: 40; Price Weekend: 50']);
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['Room', 'Day', 'Price'].map(bold), ['Garden', 'Monday', 20], [undefined, 'Friday', 30]], behind: '<mergeCells><mergeCell ref="A2:A3"/></mergeCells>' }], LOOKS), ['Room: Garden; Day: Monday; Price: 20', 'Room: Garden; Day: Friday; Price: 30']);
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

/** Styles for the cells below, by number: 1 bold, 2 struck through, 3 white. */
const LOOKS = { styles: '<fonts><font/><font><b/></font><font><strike/></font><font><color rgb="FFFFFFFF"/></font></fonts><fills><fill/></fills><cellXfs>' + [0, 1, 2, 3].map((font) => `<xf numFmtId="0" fontId="${font}" fillId="0"/>`).join('') + '</cellXfs>' };
const bold = (text: string): string => styled(1, text);
const known = async (...given: Parameters<typeof read>): Promise<readonly [string[], number, number]> => (({ blocks, hiddenParts, unreadStyles }) => [blocks.map(({ text }) => text), hiddenParts, unreadStyles] as const)(await read(...given));

test('a table behind a gap has its own names or none, and never those of the table above it', async () => {
  const first = [[bold('Card'), bold('Annual fee')], ['Classic', 100], ['Gold', 200], []];
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [...first, [bold('Room'), bold('Price 2026')], ['Single', 300], ['Double', 450]] }], LOOKS), [['Card: Classic; Annual fee: 100', 'Card: Gold; Annual fee: 200', 'Room: Single; Price 2026: 300', 'Room: Double; Price 2026: 450'], 0, 0]);
  // Whether the names go on behind the gap nobody can say.
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [...first, ['Single', 300], ['Double', 450]] }], LOOKS), [['Card: Classic; Annual fee: 100', 'Card: Gold; Annual fee: 200', 'Single; 300', 'Double; 450'], 0, 1]);
  // Where a second table stands right below the first, no names are said.
  assert.deepEqual((await known([{ name: 'Sheet1', rows: [...first.slice(0, 3), [bold('Room'), bold('Price')], ['Single', 300]] }], LOOKS))[0].slice(-2), ['Room; Price', 'Single; 300']);
  // A row that is hidden is no gap.
  assert.deepEqual((await known([{ name: 'Sheet1', rows: [...first.slice(0, 2), ['Silver', 5], ['Gold', 200]], rowSays: { 3: 'hidden="1"' } }], LOOKS))[0], ['Card: Classic; Annual fee: 100', 'Card: Gold; Annual fee: 200']);
});

test('a value merged over several columns is said of each of them, and what lies under it is left out', async () => {
  const names = [bold('Fee'), bold('Classic'), bold('Gold'), bold('Platinum')];
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [names, ['Annual fee', 100, 'old price 90', undefined], ['Late fee', 5, 6, 7]], behind: '<mergeCells><mergeCell ref="B2:D2"/></mergeCells>' }], LOOKS), [['Fee: Annual fee; Classic: 100; Gold: 100; Platinum: 100', 'Fee: Late fee; Classic: 5; Gold: 6; Platinum: 7'], 1, 0]);
  // Without names as well, so that each value keeps its place.
  assert.deepEqual((await known([{ name: 'Sheet1', rows: [['Annual fee 1', 100, undefined], ['Late fee 2', 5, 6]], behind: '<mergeCells><mergeCell ref="B1:C1"/></mergeCells>' }]))[0], ['Annual fee 1; 100; 100', 'Late fee 2; 5; 6']);
  // Below a name over two columns the first figures are no names.
  assert.deepEqual((await known([{ name: 'Sheet1', rows: [[bold('Card'), bold('Fee'), undefined], ['Blue', 5, 6], ['Green', 7, 8]], behind: '<mergeCells><mergeCell ref="B1:C1"/></mergeCells>' }], LOOKS))[0], ['Card: Blue; Fee: 5; Fee: 6', 'Card: Green; Fee: 7; Fee: 8']);
});

test('a formula whose result was saved as nothing is refused, one that gives an empty text is not', async () => {
  await assert.rejects(async () => read([{ name: 'A', rows: [['Total', '<c r="@"><f>20+5</f><v></v></c>']] }]), reasonIs('not_calculated'));
  await assert.rejects(async () => read([{ name: 'A', rows: [['Total', '<c r="@"><f>20+5</f><v/></c>']] }]), reasonIs('not_calculated'));
  assert.deepEqual(await linesOf([{ name: 'Sheet1', rows: [['Total', '<c r="@" t="str"><f>""</f><v></v></c>']] }]), ['Total']);
});

test('letters within a cell are seen or not each by themselves', async () => {
  const shared = '<si><r><t>100 SAR </t></r><r><rPr><color rgb="FFFFFFFF"/></rPr><t>staff only </t></r><r><rPr><sz val="1"/></rPr><t>999</t></r><r><rPr><strike/><sz val="11"/></rPr><t>80</t></r></si><si><r><t>SAR 10</t></r><r><rPr><vertAlign val="superscript"/></rPr><t>2</t></r><r><t> monthly</t></r></si>';
  const rows = [[bold('Item'), bold('Fee')], ['Card', '<c r="@" t="s"><v>0</v></c>'], ['Loan', '<c r="@" t="s"><v>1</v></c>'], ['Safe', `<c r="@" t="inlineStr"><is><r><t>SAR 5</t></r><r><rPr><color rgb="FFFFFFFF"/></rPr><t>7</t></r></is></c>`], ['Box', styled(2, 'SAR 70')]];
  // "SAR 10 monthly" between two other amounts may be a name: from there on none is said.
  assert.deepEqual(await known([{ name: 'Sheet1', rows }], { ...LOOKS, shared }), [['Item: Card; Fee: 100 SAR', 'Loan; SAR 10 ² monthly', 'Safe; SAR 5', 'Box'], 5, 2]);
});

test('names of columns may hold a year, and a row that only may be names is none or told of', async () => {
  const cards = Array.from({ length: 30 }, (_, index) => [`Card model number ${index}`, 100 + index, 200 + index]);
  const lines = await linesOf([{ name: 'Sheet1', rows: [[bold('Card'), bold('Fee 2025'), bold('Fee 2026')], ...cards] }], LOOKS);
  assert.deepEqual([lines.length, lines.at(-1)], [30, 'Card: Card model number 29; Fee 2025: 129; Fee 2026: 229']);
  assert.deepEqual((await known([{ name: 'Sheet1', rows: [[bold('Card'), bold('2025'), bold('2026')], ['Blue', 5, 6]] }], LOOKS)).slice(0, 3), [['Card: Blue; 2025: 5; 2026: 6'], 0, 0]);
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [[bold('Suite'), bold('2000 SAR')], ['Double', '900 SAR']] }], LOOKS), [['Suite; 2000 SAR', 'Double; 900 SAR'], 0, 1]);
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [[bold('Card'), bold('Up to 5 kg')], ['Blue', 9]] }], LOOKS), [['Card: Blue; Up to 5 kg: 9'], 0, 1]);
  // A first row that looks like the others is one of them. It has words over a figure, which may be a name with its unit: an approver is told.
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [['Wifi', 'free'], ['Parking', 20]] }]), [['Wifi; free', 'Parking; 20'], 0, 1]);
  assert.deepEqual(await known([{ name: 'Sheet1', rows: [['Card', 'Fee', 'Limit'], ['Blue', 25, 5000]] }]), [['Card; Fee; Limit', 'Blue; 25; 5000'], 0, 1]);
});

test('a number keeps what only its colour or its pattern says of it', () => {
  const formats = new Formats(false);
  const shown: readonly (readonly [number, string, string, boolean?])[] = [
    [-250, '#,##0;[Red]#,##0', '-250'], [-250.5, '$#,##0.00;[Red]$#,##0.00', '-$250.50'], [-250, '#,##0;[Red](#,##0)', '(250)'], [-250, '#,##0;#,##0', '250'], [-250, '[Blue]0;[Red]0" short"', '250 short'], [5, '[White]0', ''],
    [5551234567, '000-000-0000', '555-123-4567'], [1234, '# ##0', '1 234'], [34, '# ##0', '34'], [5, '0 "of" 10', '0 of 15'], [-1234567, '000-0000', '-123-4567'],
    [330 / 86_400, 'mm:ss', '05:30'], [3930 / 86_400, 'mm:ss', '1:05:30', true], [1.5, 'h:mm', '36:00', true], [46023, 'mmm yyyy', '2026-01'], [46023, 'yyyy', '2026'], [46023, 'd mmm', '2026-01-01', true], [0.5, '[<1]0%;0', '0.5', true], [12, '[<100]0;0.0', '12'],
    [0.125, '0%', '13%'], [0.0375, '0.00%', '3.75%'], [1234.5, '#,##0.00\\ "€"', '1,234.50 €'], [2.5, '0', '3'], [1.005, '#,##0.00', '1.01'], [-0.4, '0', '-0'],
  ];
  for (const [value, format, text, doubt = false] of shown) assert.deepEqual([formats.number(value, format), formats.doubt], [text, doubt], `${value} as ${format}`);
});
