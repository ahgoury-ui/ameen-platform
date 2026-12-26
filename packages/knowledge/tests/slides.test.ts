import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { extractFile } from '../src/reading/read.js';
import { passagesOf } from '../src/chunk.js';
import { place, pptx, shape, slideTable } from './make-office.js';
import { reasonIs } from './reason.js';

const read = async (...given: Parameters<typeof pptx>): Promise<Extracted> => extractFile(pptx(...given), 'pptx', 300_000);
const textOf = async (...given: Parameters<typeof pptx>): Promise<string> => (await read(...given)).blocks.map(({ text }) => text).join('\n');

test('slides are read in the order they are shown, the title first, with their lists and tables', async () => {
  const { blocks } = await read([
    { shapes: shape({ text: ['Blue card', 'Green card'], bullets: true }) + shape({ text: 'Cards', title: true }) + shape({ text: 'Ask at the desk.' }) },
    { shapes: shape({ text: 'الرسوم', title: true }) + slideTable([['البطاقة', 'الرسم'], ['الزرقاء', 'مجانًا'], ['الخضراء', '٤٠']]) },
  ]);
  assert.deepEqual(blocks.map(({ level, line, text, place: at }) => [level ?? line?.kind, text, at?.kind, at?.number]), [[1, 'Cards', 'slide', 1], ['item', 'Blue card', 'slide', 1], ['item', 'Green card', 'slide', 1], [undefined, 'Ask at the desk.', 'slide', 1], [1, 'الرسوم', 'slide', 2], ['row', 'البطاقة: الزرقاء; الرسم: مجانًا', 'slide', 2], ['row', 'البطاقة: الخضراء; الرسم: ٤٠', 'slide', 2]]);
});

test('no passage goes over two slides, and none stands under the title of another', async () => {
  const { blocks } = await read([{ shapes: shape({ text: 'Cards', title: true }) + shape({ text: 'Blue.' }) }, { shapes: shape({ text: 'Green.' }) }, { shapes: shape({ text: 'Red.' }) }]);
  assert.deepEqual(passagesOf(blocks, 10).map(({ heading, text, place: at }) => [heading, text, at?.number]), [['Cards', 'Blue.', 1], ['', 'Green.', 2], ['', 'Red.', 3]]);
});

const HIDDEN: Readonly<Record<string, Parameters<typeof pptx>[0][number]>> = {
  'a hidden slide': { shapes: shape({ text: 'SECRET' }), says: 'show="0"' }, 'the notes of the speaker': { shapes: '', notes: 'SECRET' }, 'a hidden shape': { shapes: shape({ text: 'SECRET', says: 'hidden="1"' }) },
  'beside the slide': { shapes: shape({ text: 'SECRET', box: [11, 1, 3, 1] }) }, 'above the slide': { shapes: shape({ text: 'SECRET', box: [1, -2, 3, 1] }) }, 'under a shape': { shapes: shape({ text: 'SECRET', box: [1, 1, 3, 1] }) + shape({ text: '', box: [0, 0, 5, 5], fill: 'FF0000' }) },
  'the colour of its ground': { shapes: shape({ text: 'SECRET', fill: '003366', look: '<a:solidFill><a:srgbClr val="003366"/></a:solidFill>' }) }, 'white on a white slide': { shapes: `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>${shape({ text: 'SECRET', look: '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' })}` }, 'tiny letters': { shapes: shape({ text: 'SECRET', look: 'sz="100"' }) },
  'a hidden group': { shapes: `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="1" name="g" hidden="1"/></p:nvGrpSpPr>${shape({ text: 'SECRET' })}</p:grpSp>` },
  'a group beside the slide': { shapes: `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="1" name="g"/></p:nvGrpSpPr><p:grpSpPr>${place([20, 1, 2, 2]).replace('</a:xfrm>', '<a:chOff x="0" y="0"/><a:chExt cx="914400" cy="914400"/></a:xfrm>')}</p:grpSpPr>${shape({ text: 'SECRET', box: [0, 0, 1, 1] })}</p:grpSp>` },
};
for (const [what, slide] of Object.entries(HIDDEN)) {
  test(`what nobody sees on a slide is left out and counted: ${what}`, async () => {
    const { blocks, hiddenParts } = await read([{ shapes: shape({ text: 'Before' }) }, slide, { shapes: shape({ text: 'After' }) }]);
    assert.deepEqual([blocks.map(({ text, place: at }) => [text, at?.number]), hiddenParts], [[['Before', 1], ['After', 3]], 1]);
  });
}

test('what may be hidden is taken, and an approver is told', async () => {
  const picture = `<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/></p:nvPicPr><p:spPr>${place([0, 0, 10, 7.5])}</p:spPr></p:pic>`;
  const { blocks, unreadStyles, pictures } = await read([{ shapes: shape({ text: 'under a picture', box: [1, 1, 3, 1] }) + picture + shape({ text: 'white', look: '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>' }) }]);
  assert.deepEqual([blocks.map(({ text }) => text), unreadStyles, pictures], [['under a picture', 'white'], 2, 1]);
});

test('what is seen is taken: white on dark, a shape that lets through, a group on the slide', async () => {
  const through = shape({ text: '', box: [0, 0, 5, 5], fill: 'FF0000' }).replace('<a:srgbClr val="FF0000"/>', '<a:srgbClr val="FF0000"><a:alpha val="20000"/></a:srgbClr>');
  assert.equal(await textOf([{ shapes: shape({ text: 'white', fill: '003366', look: '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' }) + shape({ text: 'under', box: [1, 1, 1, 1] }) + through }]), 'white\nunder');
});

test('the number of a slide is no text, a drawing is counted', async () => {
  const drawing = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="c"/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>';
  const { blocks, pictures } = await read([{ shapes: `${shape({ text: 'x' })}<p:sp><p:nvSpPr><p:cNvPr id="9" name="n"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:fld type="slidenum" id="x"><a:t>7</a:t></a:fld></a:p></p:txBody></p:sp>${drawing}` }]);
  assert.deepEqual([blocks.map(({ text }) => text), pictures], [['x'], 1]);
});

test('merged cells of a table on a slide', async () => {
  const tc = (text: string, says = ''): string => `<a:tc ${says}><a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`;
  assert.equal(await textOf([{ shapes: slideTable([['Room', 'Day', 'Price'], [tc('Garden', 'rowSpan="2"'), 'Monday', '20'], [tc('', 'vMerge="1"'), 'Friday', '30'], ['Sea', tc('any', 'gridSpan="2"'), tc('', 'hMerge="1"')]]) }]), 'Room: Garden; Day: Monday; Price: 20\nRoom: Garden; Day: Friday; Price: 30\nRoom: Sea; Day: any; Price: any');
});

test('a slide show that names slides it does not hold is refused', async () => {
  await assert.rejects(async () => read([{ shapes: shape({ text: 'x' }) }], [{ name: 'ppt/_rels/presentation.xml.rels', content: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>' }]), reasonIs('malformed'));
});
