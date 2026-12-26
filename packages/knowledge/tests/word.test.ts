import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { extractFile } from '../src/reading/read.js';
import { cell, docx, heading, item, NS, para, run, table, type Part } from './make-office.js';
import { reasonIs } from './reason.js';

const read = async (body: string, more: readonly Part[] = [], links: Parameters<typeof docx>[2] = []): Promise<Extracted> => extractFile(docx(body, more, links), 'docx', 300_000);
const textOf = async (...given: Parameters<typeof read>): Promise<string> => (await read(...given)).blocks.map(({ text }) => text).join('\n');

/** A cell in bold letters. */
const name = (text: string, look: string | number = ''): string => cell(para(run(text, '<w:b/>')), typeof look === 'string' ? look : '');

test('a Word file gives its headings, paragraphs, lists and tables in their order', async () => {
  const { blocks } = await read(heading('Gift cards') + para('We sell cards.') + heading('Not covered', 2) + para('We do not refund:') + item('used cards') + item('torn cards', 1) + table([['Card', 'Fee'].map(name), ['Blue', '25'], ['Green', '40']]) + para(`${run('One ')}${run('sentence', '<w:b/>')}<w:r><w:tab/></w:r>${run('more.')}`));
  assert.deepEqual(blocks.map(({ level, text, line }) => [level ?? line?.kind, text]), [[1, 'Gift cards'], [undefined, 'We sell cards.'], [2, 'Not covered'], [undefined, 'We do not refund:'], ['item', 'used cards'], ['item', 'torn cards'], ['row', 'Card: Blue; Fee: 25'], ['row', 'Card: Green; Fee: 40'], [undefined, 'One sentence more.']]);
  assert.equal(blocks[5]?.line?.lead, 'We do not refund: used cards');
  assert.ok(blocks.every(({ place }) => place === undefined));
});

test('Arabic of a Word file keeps its order, and its drawn forms are letters', async () => {
  const { blocks } = await read(heading('بطاقات الهدايا') + para('رسوم البطاقة الزرقاء 25 درهمًا (شهريًا).') + para('ﺍﻟﺮﺳﻮﻡ ﻻ ﺗﺮﺩ') + table([['البطاقة', 'الرسم'].map(name), ['الزرقاء', '٢٥']]));
  assert.deepEqual(blocks.map(({ text }) => text), ['بطاقات الهدايا', 'رسوم البطاقة الزرقاء 25 درهمًا (شهريًا).', 'الرسوم لا ترد', 'البطاقة: الزرقاء; الرسم: ٢٥']);
});

const box = (inside: string, says = ''): string => `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor behindDoc="1"><wp:docPr id="1" name="b" ${says}/><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>${inside}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback>${para('SECRET')}</mc:Fallback></mc:AlternateContent></w:r>`;

const HIDDEN: Readonly<Record<string, string>> = {
  'hidden letters': para(run('SECRET', '<w:vanish/>')), 'a hidden style': para(run('SECRET', '<w:rStyle w:val="Secret"/>')), 'white letters': para(run('SECRET', '<w:color w:val="FFFFFF"/>')), 'nearly white ones': para(run('SECRET', '<w:color w:val="F5F5F5"/>')), 'tiny ones': para(run('SECRET', '<w:sz w:val="2"/>')),
  'the colour of their ground': para(run('SECRET', '<w:color w:val="112233"/><w:shd w:val="clear" w:fill="112233"/>')), 'the colour of the cell': table([[cell(para(run('SECRET', '<w:color w:val="112233"/>')), '<w:shd w:val="clear" w:fill="112233"/>'), 'b'], ['c', 'd']]),
  'deleted letters': para(`<w:del w:id="1"><w:r><w:delText>SECRET</w:delText></w:r></w:del>${run('x')}`), 'deleted letters written as others': para(`<w:del w:id="1">${run('SECRET')}</w:del>`), 'letters moved elsewhere': para(`<w:moveFrom w:id="1">${run('SECRET')}</w:moveFrom>`), 'a deleted row': table([['a', 'b'], ['<w:trPr><w:del w:id="1"/></w:trPr>', cell('SECRET'), 'x'], ['c', 'd']]),
  'a hidden box': para(box(para('SECRET'), 'hidden="1"')),
};
for (const [what, body] of Object.entries(HIDDEN)) {
  test(`what a reader of a Word file does not see is left out and counted: ${what}`, async () => {
    const { blocks, hiddenParts } = await read(para('Before') + body + para('After'));
    const text = blocks.map((block) => block.text).join('\n');
    assert.ok(!text.includes('SECRET') && text.includes('Before') && text.includes('After'), text);
    assert.equal(hiddenParts, 1);
  });
}

test('what a page shows is taken: letters put in, boxes, white on dark, notes of the foot', async () => {
  assert.equal(await textOf(para(`<w:ins w:id="1">${run('put in')}</w:ins>`) + para(box(para('in a box')) + run('beside it')) + para(run('white', '<w:color w:val="FFFFFF"/><w:shd w:val="clear" w:fill="003366"/>'))), 'put in\nin a box\nbeside it\nwhite');
  const notes = { name: 'word/footnotes.xml', content: `<w:footnotes ${NS}><w:footnote w:type="separator" w:id="0">${para('SECRET')}</w:footnote><w:footnote w:id="2">${para('Except on Sundays.')}</w:footnote><w:footnote w:id="3">${para('SECRET')}</w:footnote></w:footnotes>` };
  const { blocks, hiddenParts } = await read(para(`${run('Entry is free.')}<w:r><w:footnoteReference w:id="2"/></w:r>`) + para('More.'), [notes], [['rId9', 'footnotes', 'footnotes.xml']]);
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts], [['Entry is free.', 'Except on Sundays.', 'More.'], 1]);
});

test('letters after a box are judged by their own look and not by that of the box', async () => {
  const inner = box(para('in a box')).replace('<w:r>', '<w:r><w:rPr><w:vanish/></w:rPr>').replace(/<\/w:r>$/, '<w:t>SECRET</w:t></w:r>');
  assert.equal(await textOf(para(inner) + para('x')), 'in a box\nx');
});

test('white letters on a ground nobody can tell are taken, and an approver is told', async () => {
  const { blocks, unreadStyles, hiddenParts } = await read(table([['<w:trPr><w:tblHeader/></w:trPr>', cell(para(run('Card', '<w:color w:val="FFFFFF"/>'))), 'Fee'], ['Blue', '25']], '<w:tblStyle w:val="Fancy"/>'));
  assert.deepEqual([blocks[0]?.text, unreadStyles, hiddenParts], ['Card: Blue; Fee: 25', 1, 0]);
});

test('orders to Word are not text and what came of them is, but for the number of a page', async () => {
  const field = (order: string, result: string): string => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${order}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(result)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  assert.equal(await textOf(para(field('INCLUDETEXT "file:///c:/x"', 'result')) + para(`${run('Page ')}${field(' PAGE ', '7')}${run(' of ')}<w:fldSimple w:instr=" NUMPAGES ">${run('9')}</w:fldSimple>`)), 'result');
});

test('the head of the pages is said once and before the text, and only if pages show it', async () => {
  const section = '<w:sectPr><w:headerReference w:type="default" r:id="h1"/><w:headerReference w:type="first" r:id="h2"/><w:footerReference w:type="default" r:id="h1"/></w:sectPr>';
  const { blocks, hiddenParts } = await read(para('Text') + section, [{ name: 'word/h1.xml', content: `<w:hdr ${NS}>${para('Only until June')}</w:hdr>` }, { name: 'word/h2.xml', content: `<w:hdr ${NS}>${para('SECRET')}</w:hdr>` }], [['h1', 'header', 'h1.xml'], ['h2', 'header', 'h2.xml']]);
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts], [['Only until June', 'Text'], 1]);
});

test('comments, formulas and signs nobody can name are counted', async () => {
  const { hiddenParts, pictures } = await read(para(`${run('x')}<w:r><w:sym w:font="Wingdings" w:char="F0FC"/><w:sym w:font="Wingdings" w:char="F011"/></w:r><m:oMath><m:r><m:t>SECRET</m:t></m:r></m:oMath>`), [{ name: 'word/comments.xml', content: `<w:comments ${NS}><w:comment w:id="1">${para('SECRET')}</w:comment></w:comments>` }], [['c', 'comments', 'comments.xml']]);
  assert.deepEqual([hiddenParts, pictures], [1, 2]);
});

test('numbers with words are said, and those without are not', async () => {
  assert.equal(await textOf(item('Fees', 0, 2) + item('Refunds', 0, 2) + item('dot')), 'Article 1. Fees\nArticle 2. Refunds\ndot');
});

test('cells over several rows are said in each of them, and a cell over all columns heads the rows below', async () => {
  const merged = table([['Room', 'Day', 'Price'].map(name), [cell('Garden', '<w:vMerge w:val="restart"/>'), 'Monday', '20'], [cell('', '<w:vMerge/>'), 'Friday', '30'], [cell('Summer 2', '<w:gridSpan w:val="3"/>')], ['Sea', 'Monday', '50']]);
  assert.equal(await textOf(merged), 'Room: Garden; Day: Monday; Price: 20\nRoom: Garden; Day: Friday; Price: 30\nSummer 2\nSummer 2 – Room: Sea; Day: Monday; Price: 50');
  await assert.rejects(async () => read(table([[cell('a', '<w:gridSpan w:val="100000000"/>')]])), reasonIs('malformed'));
  assert.equal(await textOf(table([[cell(heading('A') + para('left')), cell(heading('B') + para('right'))]])), 'A left\nB right');
});

test('styles that rest on each other in a circle are refused', async () => {
  const styles = { name: 'word/styles.xml', content: `<w:styles ${NS}><w:style w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:styleId="B"><w:basedOn w:val="A"/></w:style></w:styles>` };
  await assert.rejects(async () => read(para(run('x'), '<w:pStyle w:val="A"/>'), [styles]), reasonIs('malformed'));
});

test('a file with nothing but a picture has no text', async () => {
  await assert.rejects(async () => read(para('<w:r><w:drawing/></w:r>')), reasonIs('no_text'));
});

const FEET = { name: 'word/footnotes.xml', content: `<w:footnotes ${NS}><w:footnote w:id="2">${para('Rivers are listed in the annex.')}</w:footnote><w:footnote w:id="3">${para(`${run('Only in 2026, not for ')}${run('SECRET', '<w:strike/>')}${run('groups.')}`)}</w:footnote></w:footnotes>` };
const foot = (id: number): string => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
const withFeet = async (body: string): Promise<Extracted> => read(body, [FEET], [['rId9', 'footnotes', 'footnotes.xml']]);

test('a note on an item or on the sentence before a list does not take from the items what they are items of', async () => {
  const one = item('flood damage').replace('</w:p>', `${foot(2)}</w:p>`);
  const { blocks } = await withFeet(para('We do not cover:') + one + item('war damage'));
  assert.deepEqual(blocks.map(({ text, line }) => [text, line?.lead]), [['We do not cover:', undefined], ['flood damage', 'We do not cover:'], ['Rivers are listed in the annex.', undefined], ['war damage', 'We do not cover:']]);
  const before = await withFeet(para(`${run('We do not cover:')}${foot(2)}`) + item('war damage'));
  assert.equal(before.blocks.at(-1)?.line?.lead, 'We do not cover:');
  // A paragraph between two items may belong to the first: the list goes on, and an approver is told.
  const broken = await read(para('We do not cover:') + item('flood damage') + para('This means rivers.') + item('war damage') + para('We cover:') + item('fire'));
  assert.deepEqual([broken.blocks.filter(({ line }) => line).map(({ line }) => line?.lead), broken.unreadStyles], [['We do not cover:', 'We do not cover:', 'We cover:'], 1]);
});

test('a note in a cell is said with its cell', async () => {
  // With words behind the figure it is another kind of value than the one above, and from there on no names are said.
  const { blocks, hiddenParts } = await withFeet(table([['<w:trPr><w:tblHeader/></w:trPr>', cell('Room'), 'Price'], ['Sea', '30'], ['Garden', cell(para(`${run('20')}${foot(3)}`))]]));
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts], [['Room: Sea; Price: 30', 'Garden; 20 (Only in 2026, not for groups.)'], 2]);
});

test('letters above and below the line, and those struck through', async () => {
  const { blocks, hiddenParts, unreadStyles } = await read(para(`${run('The limit is 10')}${run('6', '<w:vertAlign w:val="superscript"/>')}${run(' riyals for ')}${run('500 SAR', '<w:strike/>')}${run('600 SAR', '<w:dstrike/>')}${run('800 SAR, 30 m')}${run('2', '<w:position w:val="8"/>')}${run(' and CO')}${run('2', '<w:vertAlign w:val="subscript"/>')}`));
  assert.deepEqual([blocks[0]?.text, hiddenParts, unreadStyles], ['The limit is 10 ⁶ riyals for 800 SAR, 30 m² and CO₂', 2, 1]);
});

test('paragraphs are numbered as Word numbers them', async () => {
  const level = (format: string, text: string, at = 0, more = ''): string => `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = (kinds: readonly string[], lists: string): Part => ({ name: 'word/numbering.xml', content: `<w:numbering ${NS}>${kinds.map((levels, index) => `<w:abstractNum w:abstractNumId="${index}">${levels}</w:abstractNum>`).join('')}${lists}</w:numbering>` });
  const list = (id: number, kind: number, more = ''): string => `<w:num w:numId="${id}"><w:abstractNumId w:val="${kind}"/>${more}</w:num>`;
  const numbered = async (kinds: readonly string[], lists: string, body: string): Promise<readonly [string, number]> => (({ blocks, unreadStyles }) => [blocks.map(({ text }) => text).join('|'), unreadStyles] as const)(await read(body, [numbering(kinds, lists)]));
  const anew = '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>';
  assert.deepEqual(await numbered([level('decimal', 'Article %1')], list(1, 0) + list(2, 0, anew), item('a') + item('b') + item('c', 0, 2) + item('d', 0, 2) + item('e')), ['Article 1 a|Article 2 b|Article 1 c|Article 2 d|Article 3 e', 0]);
  // An empty paragraph has a number as well; one that was deleted with its end has none.
  const gone = item('').replace('</w:pPr>', '<w:rPr><w:del w:id="1"/></w:rPr></w:pPr>');
  assert.deepEqual(await numbered([level('upperRoman', 'Chapter %1')], list(1, 0), item('a') + item('') + gone + item('b')), ['Chapter I a|Chapter III b', 0]);
  assert.deepEqual(await numbered([level('decimal', 'Part %1') + level('lowerLetter', 'Part %1%2', 1)], list(1, 0), item('a') + item('b', 1) + item('c', 1) + item('d') + item('e', 1)), ['Part 1 a|Part 1a b|Part 1b c|Part 2 d|Part 2a e', 0]);
  assert.deepEqual(await numbered([level('arabicAbjad', 'المادة %1')], list(1, 0), item('a') + item('b') + item('c')), ['المادة أ a|المادة ب b|المادة ج c', 0]);
  assert.deepEqual(await numbered([level('decimal', 'Rule %1')], list(1, 0, `<w:lvlOverride w:ilvl="0">${level('upperLetter', 'Rule %1')}</w:lvlOverride>`), item('a') + item('b')), ['Rule A a|Rule B b', 0]);
  assert.deepEqual(await numbered([level('koreanCounting', 'Article %1')], list(1, 0), item('a') + item('b')), ['a|b', 2]);
});

test('a cell over several columns is said of each, and what stands in a cell that is covered is left out', async () => {
  const { blocks, hiddenParts, unreadStyles } = await read(table([['Fee', 'Classic', 'Gold'].map((text) => name(text)), ['Annual', cell('100', '<w:gridSpan w:val="2"/>')], [cell('Late', '<w:vMerge w:val="restart"/>'), '5', '6'], [cell('SECRET', '<w:vMerge/>'), '7', '8']]));
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts, unreadStyles], [['Fee: Annual; Classic: 100; Gold: 100', 'Fee: Late; Classic: 5; Gold: 6', 'Fee: Late; Classic: 7; Gold: 8'], 1, 0]);
  // Names of their own below a name over two columns, and borders that are not quite in line.
  assert.equal(await textOf(table([[name('Room'), name('Price', '<w:gridSpan w:val="2"/>')], [cell('', '<w:vMerge/>'), name('Weekday'), name('Weekend')], ['Sea', '20', '30']])), 'Room: Sea; Price Weekday: 20; Price Weekend: 30');
  assert.equal(await textOf(table([[name('Card'), name('Fee', '<w:gridSpan w:val="2"/>'), name('Limit')], [cell('Blue', '<w:gridSpan w:val="2"/>'), '25', '500']])), 'Card: Blue; Fee: 25; Limit: 500');
});

test('names of columns are bold also where the style of the table says so, and only if the table takes that from it', async () => {
  const styles = { name: 'word/styles.xml', content: `<w:styles ${NS}><w:style w:type="table" w:styleId="Fees"><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style></w:styles>` };
  const of = async (look: string): Promise<readonly [string[], number]> => (({ blocks, unreadStyles }) => [blocks.map(({ text }) => text), unreadStyles] as const)(await read(table([['Card', 'Fee', 'Limit'], ['Blue', '25', '500']], `<w:tblStyle w:val="Fees"/>${look}`), [styles]));
  for (const look of ['<w:tblLook w:firstRow="1"/>', '<w:tblLook w:val="04A0"/>']) assert.deepEqual(await of(look), [['Card: Blue; Fee: 25; Limit: 500'], 0], look);
  assert.deepEqual(await of('<w:tblLook w:firstRow="0"/>'), [['Card; Fee; Limit', 'Blue; 25; 500'], 1]);
});
