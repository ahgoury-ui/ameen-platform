import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { extractFile } from '../src/reading/read.js';
import { passagesOf } from '../src/chunk.js';
import { NS, place, pptx, relations, shape, slideTable } from './make-office.js';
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
  const { blocks, unreadStyles, pictures } = await read([{ shapes: shape({ text: 'under a picture', box: [1, 1, 3, 1] }) + picture + shape({ text: 'white', box: [1, 3, 3, 1], look: '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>' }) }]);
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

const told = async (shapes: string, more: Parameters<typeof pptx>[1] = []): Promise<readonly [string[], number]> => (({ blocks, unreadStyles }) => [blocks.map(({ text }) => text), unreadStyles] as const)(await read([{ shapes }], more));
const at = (text: string, x: number, y: number, width = 3, height = 0.5): string => shape({ text, box: [x, y, width, height] });

test('boxes are read from above to below and from the side the writing begins on, whatever order the file has them in', async () => {
  const stack = ['Classic card', 'Annual fee 100 riyals.', 'Gold card', 'Annual fee 500 riyals.'];
  assert.deepEqual(await told(at('Classic card', 1, 1) + at('Gold card', 1, 3) + at('Annual fee 500 riyals.', 1, 3.6) + at('Annual fee 100 riyals.', 1, 1.6)), [stack, 0]);
  assert.deepEqual(await told(at('100 SAR', 5, 1) + at('Annual fee', 1, 1)), [['Annual fee', '100 SAR'], 0]);
  assert.deepEqual(await told(at('١٠٠ ريال', 1, 1) + at('الرسوم السنوية', 5, 1)), [['الرسوم السنوية', '١٠٠ ريال'], 0]);
});

test('boxes in rows and in columns at once are told of, because nobody can say which belong together', async () => {
  // Two cards side by side, each with its fee below it.
  assert.deepEqual(await told(at('Classic', 1, 1) + at('Gold', 6, 1) + at('100 SAR', 1, 1.6) + at('500 SAR', 6, 1.6)), [['Classic', '100 SAR', 'Gold', '500 SAR'], 1]);
  assert.deepEqual((await told(at('One', 1, 1) + at('Two', 2, 1.2)))[1], 1);
  // What is a group belongs together.
  const group = (x: number, inside: string): string => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="1" name="g"/></p:nvGrpSpPr><p:grpSpPr>${place([x, 1, 3, 2]).replace('</a:xfrm>', `<a:chOff x="${x * 914_400}" y="914400"/><a:chExt cx="${3 * 914_400}" cy="${2 * 914_400}"/></a:xfrm>`)}</p:grpSpPr>${inside}</p:grpSp>`;
  assert.deepEqual(await told(group(6, at('500 SAR', 6, 1.6) + at('Gold', 6, 1)) + group(1, at('Classic', 1, 1) + at('100 SAR', 1, 1.6))), [['Classic', '100 SAR', 'Gold', '500 SAR'], 0]);
});

test('a box that takes its place from the layout is read where the layout has it, and words of the layout are counted', async () => {
  const layout = (inside: string): Parameters<typeof pptx>[1] => [
    { name: 'ppt/slides/_rels/slide1.xml.rels', content: relations([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: `<p:sldLayout ${NS}><p:cSld><p:spTree>${inside}</p:spTree></p:cSld></p:sldLayout>` },
  ];
  const shapes = at('Below.', 1, 5) + shape({ text: ['Blue', 'Green'], bullets: true });
  const holder = shape({ text: 'Click here', bullets: true, box: [1, 2, 8, 2] });
  assert.deepEqual(await told(shapes, layout(holder)), [['Blue', 'Green', 'Below.'], 0]);
  assert.equal((await read([{ shapes }], layout(holder + shape({ text: 'Only until June' })))).pictures, 1);
  assert.equal((await told(shapes))[1], 1);
});

test('letters on a slide that are struck through, or above their line', async () => {
  const { blocks, hiddenParts, unreadStyles } = await read([{ shapes: shape({ text: '500 SAR', look: 'strike="sngStrike"' }).replace('</a:p>', '<a:r><a:rPr/><a:t>800 SAR for 10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>2</a:t></a:r></a:p>') }]);
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts, unreadStyles], [['800 SAR for 10 ²'], 1, 1]);
});

test('names of a table on a slide that hold figures like those below them are no names', async () => {
  assert.deepEqual(await told(slideTable([['Suite', '2000 SAR'], ['Double', '900 SAR']])), [['Suite; 2000 SAR', 'Double; 900 SAR'], 1]);
  const covered = '<a:tc hMerge="1"><a:txBody><a:p><a:r><a:t>SECRET</a:t></a:r></a:p></a:txBody></a:tc>';
  assert.equal((await read([{ shapes: slideTable([['Room', 'Day', 'Price'], ['Sea', '<a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>any</a:t></a:r></a:p></a:txBody></a:tc>', covered]]) }])).hiddenParts, 1);
});
