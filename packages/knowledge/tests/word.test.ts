import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { extractFile } from '../src/reading/read.js';
import { cell, docx, heading, item, NS, para, run, table, type Part } from './make-office.js';
import { reasonIs } from './reason.js';

const read = async (body: string, more: readonly Part[] = [], links: Parameters<typeof docx>[2] = []): Promise<Extracted> => extractFile(docx(body, more, links), 'docx', 300_000);
const textOf = async (...given: Parameters<typeof read>): Promise<string> => (await read(...given)).blocks.map(({ text }) => text).join('\n');

test('a Word file gives its headings, paragraphs, lists and tables in their order', async () => {
  const { blocks } = await read(heading('Gift cards') + para('We sell cards.') + heading('Not covered', 2) + para('We do not refund:') + item('used cards') + item('torn cards', 1) + table([['Card', 'Fee'], ['Blue', '25'], ['Green', '40']]) + para(`${run('One ')}${run('sentence', '<w:b/>')}<w:r><w:tab/></w:r>${run('more.')}`));
  assert.deepEqual(blocks.map(({ level, text, line }) => [level ?? line?.kind, text]), [[1, 'Gift cards'], [undefined, 'We sell cards.'], [2, 'Not covered'], [undefined, 'We do not refund:'], ['item', 'used cards'], ['item', 'torn cards'], ['row', 'Card: Blue; Fee: 25'], ['row', 'Card: Green; Fee: 40'], [undefined, 'One sentence more.']]);
  assert.equal(blocks[5]?.line?.lead, 'We do not refund: used cards');
  assert.ok(blocks.every(({ place }) => place === undefined));
});

test('Arabic of a Word file keeps its order, and its drawn forms are letters', async () => {
  const { blocks } = await read(heading('بطاقات الهدايا') + para('رسوم البطاقة الزرقاء 25 درهمًا (شهريًا).') + para('ﺍﻟﺮﺳﻮﻡ ﻻ ﺗﺮﺩ') + table([['البطاقة', 'الرسم'], ['الزرقاء', '٢٥']]));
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
  const merged = table([['Room', 'Day', 'Price'], [cell('Garden', '<w:vMerge w:val="restart"/>'), 'Monday', '20'], [cell('', '<w:vMerge/>'), 'Friday', '30'], [cell('Summer 2', '<w:gridSpan w:val="3"/>')], ['Sea', 'Monday', '50']]);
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
