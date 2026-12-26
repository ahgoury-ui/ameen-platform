import assert from 'node:assert/strict';
import test from 'node:test';
import { passagesOf } from '../src/chunk.js';
import type { Extracted } from '../src/extract/blocks.js';
import { extractFile } from '../src/reading/read.js';
import { arabic, line, pdf, seen } from './make-pdf.js';
import { reasonIs } from './reason.js';

const read = async (...given: Parameters<typeof pdf>): Promise<Extracted> => extractFile(pdf(...given), 'pdf', 300_000);
const linesOf = async (...given: Parameters<typeof pdf>): Promise<string[]> => (await read(...given)).blocks.map(({ text }) => text);
/** Lines one below the other. */
const lines = (x: number, y: number, texts: readonly string[], size = 11): string => texts.map((text, index) => line(x, y - index * size * 1.3, text, size)).join('');
const fill = (box: string, colour = '1 0 0'): string => `${colour} rg ${box} re f 0 g\n`;

test('a page gives its headings, paragraphs and lists in the order they are read', async () => {
  const { blocks } = await read([
    lines(60, 600, ['Used cards are not refunded.']) + line(60, 750, 'Gift cards', 20) + lines(60, 720, ['We sell cards in every branch of the shop, and they are', 'valid for one year from the day they were bought at the desk.']) + line(60, 680, 'Refunds', 14) + lines(60, 660, ['We do not refund:']) + lines(75, 645, ['- cards that were used, or that', '  were torn', '- cards from elsewhere']),
  ]);
  assert.deepEqual(blocks.map(({ level, line: of, text, place }) => [level ?? of?.kind, text, place?.kind, place?.number]), [
    [1, 'Gift cards', 'page', 1], [undefined, 'We sell cards in every branch of the shop, and they are valid for one year from the day they were bought at the desk.', 'page', 1], [2, 'Refunds', 'page', 1], [undefined, 'We do not refund:', 'page', 1], ['item', 'cards that were used, or that were torn', 'page', 1], ['item', 'cards from elsewhere', 'page', 1], [undefined, 'Used cards are not refunded.', 'page', 1],
  ]);
});

test('Arabic is brought into the order it is read in: letters, words, numbers, brackets and other writing', async () => {
  const said = ['رسوم البطاقة 25 درهم', 'من 9:30 الى 17:00', 'رسوم (شهرية) 7.5%', 'بطاقة Blue Card 24 جديدة', 'من ٢٥ الى ٣٠', '1.500 درهم'];
  for (const forms of [true, false]) assert.deepEqual(await linesOf([said.map((text, index) => arabic(540, 700 - 40 * index, text, 11, forms)).join('')]), said);
});

test('marks over letters stay with their letter, and one sign for two letters is both', async () => {
  const word = seen(100, 700, 'ﺪﻤﺤﻣ', 20);
  // From left to right the letters are dal, meem, hah, meem; the mark stands over the second.
  assert.deepEqual(await linesOf([word + seen(110, 700, '\u064e', 20)]), ['\u0645\u062d\u0645\u064e\u062f']);
  assert.deepEqual(await linesOf([seen(100, 700, 'ﻡﻼﺳ', 20)]), ['سلام']);
});

test('columns of a text are read one after the other, from the right where the text is', async () => {
  const left = ['The first column says that cards', 'are sold in every branch of the', 'shop and that they never end.'];
  const right = ['The second column says that no', 'card is refunded once it was in', 'use, not even for a day at all.'];
  assert.deepEqual(await linesOf([lines(50, 700, left) + lines(320, 700, right)]), [left.join(' '), right.join(' ')]);
  const [first, second] = [['تباع البطاقات في كل فروع المتجر كلها', 'وهي صالحة لمدة سنة كاملة من يوم', 'شرائها من مكتب الاستقبال في الفرع.'], ['لا ترد قيمة البطاقة بعد استعمالها', 'ولو ليوم واحد فقط من ايام السنة', 'ولا تستبدل ببطاقة اخرى من المتجر.']];
  const column = (at: number, texts: readonly string[]): string => texts.map((text, index) => arabic(at, 700 - 15 * index, text)).join('');
  assert.deepEqual(await linesOf([column(280, second) + column(550, first)]), [first.join(' '), second.join(' ')]);
});

test('columns whose lines are not level, points that are drawn, and letters of Persian within Arabic', async () => {
  const left = ['The first column says that cards', 'are sold in every branch of the', 'shop and that they never end.'];
  const right = ['The second column says that no', 'card is refunded once it was in', 'use, not even for a day at all.'];
  assert.deepEqual(await linesOf([line(60, 750, 'A line above both of them that goes over the whole width of this page here.') + lines(50, 700, left) + lines(320, 695, right)]), ['A line above both of them that goes over the whole width of this page here.', left.join(' '), right.join(' ')]);
  const dot = (x: number, y: number): string => `${x} ${y} m ${x + 2} ${y + 3} ${x + 3} ${y + 3} ${x + 4} ${y} c ${x + 3} ${y - 1} ${x + 2} ${y - 1} ${x} ${y} c f\n`;
  const { blocks } = await read([dot(50, 702) + line(60, 700, 'used') + dot(50, 682) + line(60, 680, 'torn') + dot(545, 642) + arabic(540, 640, 'بطاقة')]);
  assert.deepEqual(blocks.map(({ text, line: of }) => [text, of?.kind]), [['used', 'item'], ['torn', 'item'], ['بطاقة', 'item']]);
  assert.deepEqual(await linesOf([arabic(540, 700, 'يهتم به', 11, false)], {}, new Map([['ي', 'ی'], ['ه', 'ھ']])), ['يهتم به']);
});

/** `names`: the first row stands in bold letters. */
const grid = (rows: readonly (readonly string[])[], y = 700, xs = [60, 200, 330], names = true): string => rows.map((cells, row) => cells.map((text, column) => (text === '' ? '' : line(xs[column] as number, y - 20 * row, text, 11, names && row === 0))).join('')).join('');
const plain = (rows: readonly (readonly string[])[], y = 700): string => grid(rows, y, undefined, false);

test('a table says the names of its columns with each row, with lines drawn and without, and from the right', async () => {
  const rows = [['Card', 'Fee', 'Limit'], ['Blue', '25', '5000'], ['Green', '40', '9000']];
  const expected = ['Card: Blue; Fee: 25; Limit: 5000', 'Card: Green; Fee: 40; Limit: 9000'];
  assert.deepEqual(await linesOf([grid(rows)]), expected);
  const { blocks } = await read([line(60, 740, 'Fees for one month:') + grid(rows) + lines(60, 610, ['All fees may change without a word to anybody.'])]);
  assert.deepEqual(blocks.map(({ text }) => text), ['Fees for one month:', ...expected, 'All fees may change without a word to anybody.']);
  assert.equal(blocks[1]?.line?.lead, 'Fees for one month:');
  assert.deepEqual(await linesOf([arabic(500, 700, 'البطاقة', 11, true, true) + arabic(300, 700, 'الرسوم', 11, true, true) + arabic(500, 680, 'الزرقاء') + arabic(300, 680, '25')]), ['البطاقة: الزرقاء; الرسوم: 25']);
  // Cells of two lines between drawn lines are one row.
  const ruled = [710, 690, 650, 630].map((y) => `60 ${y} 340 0.5 re f\n`).join('');
  assert.deepEqual(await linesOf([ruled + grid([['Card', 'Fee', 'Limit']]) + line(60, 676, 'Blue') + line(200, 676, '25 for') + line(330, 676, '5000') + line(60, 660, 'card') + line(200, 660, 'a month') + plain([['Green', '40 for a month', '9000']], 636)]), ['Card: Blue card; Fee: 25 for a month; Limit: 5000', 'Card: Green; Fee: 40 for a month; Limit: 9000']);
});

test('a table and a paragraph go on over the end of a page, and each passage knows its pages', async () => {
  const { blocks } = await read([
    lines(60, 760, ['Cards', 'x'].slice(0, 1), 20) + line(60, 100, 'A card that was sold in one of our branches is valid for one year, and it is not'),
    line(60, 760, 'refunded after that year.') + grid([['Card', 'Fee'], ['Blue', '25']], 120),
    grid([['Card', 'Fee'], ['Green', '40']], 760) + line(60, 650, 'The end of it.'),
  ]);
  assert.deepEqual(blocks.map(({ text, place }) => [text, place?.number, place?.to]), [['Cards', 1, undefined], ['A card that was sold in one of our branches is valid for one year, and it is not refunded after that year.', 1, 2], ['Card: Blue; Fee: 25', 2, undefined], ['Card: Green; Fee: 40', 3, undefined], ['The end of it.', 3, undefined]]);
  // Two tables, one on each page: each has a passage of its own.
  assert.deepEqual(passagesOf(blocks, 99).map(({ place }) => place), [{ kind: 'page', number: 1, to: 3 }, { kind: 'page', number: 1, to: 3 }]);
});

test('what stands on every page is said once, and the number of a page is not said', async () => {
  const page = (number: number, text: string): string => line(60, 780, 'Terms of the shop, 2026') + line(60, 500, text) + line(280, 20, `Page ${number} of 3`);
  assert.deepEqual(await linesOf([page(1, 'One is said here.'), page(2, 'Two is said here.'), page(3, 'Three is said here.')]), ['Terms of the shop, 2026', 'One is said here.', 'Two is said here.', 'Three is said here.']);
  // A page that ends with a number of its own keeps it.
  assert.deepEqual(await linesOf([line(60, 700, 'The fee is') + line(60, 500, '25')]), ['The fee is', '25']);
});

test('a word cut at the end of a line is one again where the document knows it', async () => {
  assert.deepEqual(await linesOf([lines(60, 700, ['Every customer is welcome in our shop, and each cus-', 'tomer gets a card. Our cards are strictly non-', 'refundable and are never paid out to anybody at all.'])]), ['Every customer is welcome in our shop, and each customer gets a card. Our cards are strictly non-refundable and are never paid out to anybody at all.']);
});

const S = line(60, 600, 'SECRET');
const form = (content: string, says = ''): string => `<< /Type /XObject /Subtype /Form /BBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> >> ${says} /Length ${content.length} >>\nstream\n${content}\nendstream`;
const HIDDEN: Readonly<Record<string, readonly [content: string, options?: Parameters<typeof pdf>[1]]>> = {
  'drawn without ink': [`3 Tr ${S} 0 Tr`], 'used as a mask only': [`q 7 Tr ${S} Q`], 'white': [`1 g ${S} 0 g`], 'nearly white': [`0.97 g ${S} 0 g`], 'the colour of its ground': [`${fill('50 590 200 30', '0 0.2 0.4')}0 0.2 0.4 rg ${S} 0 g`],
  'tiny': [line(60, 600, 'SECRET', 1)], 'tiny by its matrix': [`q 0.05 0 0 0.05 0 0 cm ${S} Q`], 'beside the page': [line(700, 600, 'SECRET')], 'below the page': [line(60, -40, 'SECRET')], 'outside what the page shows': [line(60, 30, 'SECRET'), { page: '/CropBox [0 50 600 800]' }],
  'cut away': [`q 300 300 50 50 re W n ${S} Q`], 'under a field': [`${S}${fill('50 590 200 30')}`], 'under a white field': [`${S}${fill('50 590 200 30', '1 1 1')}`],
  'under a picture': [`${S} q 200 0 0 40 50 590 cm /Im Do Q`, { objects: ['<< /Type /XObject /Subtype /Image /Width 9 /Height 9 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 3 >>\nstream\nabc\nendstream'], resources: '/XObject << /Im 10 0 R >>' }],
  'without a colour one sees': [`q /GS gs ${S} Q`, { objects: ['<< /ca 0.01 >>'], resources: '/ExtGState << /GS 10 0 R >>' }],
  'on a layer that is off': [`/OC /L BDC ${S} EMC`, { objects: ['<< /Type /OCG /Name (L) >>'], resources: '/Properties << /L 10 0 R >>', catalog: '/OCProperties << /OCGs [10 0 R] /D << /OFF [10 0 R] >> >>' }],
  'in a group nobody sees': ['q /GS gs /Fm Do Q', { objects: ['<< /ca 0.01 >>', form(S, '/Group << /S /Transparency >>')], resources: '/ExtGState << /GS 10 0 R >> /XObject << /Fm 11 0 R >>' }],
  'in a part drawn outside its box': ['/Fm Do', { objects: [form(S).replace('[0 0 600 800]', '[0 0 50 50]')], resources: '/XObject << /Fm 10 0 R >>' }],
};
for (const [what, [content, options]] of Object.entries(HIDDEN)) {
  test(`what nobody sees on a page is left out and counted: ${what}`, async () => {
    const { blocks, hiddenParts, unreadStyles } = await read([line(60, 700, 'Before.') + content + line(60, 500, 'After.')], options);
    assert.deepEqual([blocks.map(({ text }) => text).join(' '), hiddenParts, unreadStyles], ['Before. After.', 1, 0]);
  });
}

test('what is seen is taken: white on dark, in a frame, in a part of its own', async () => {
  const content = `${fill('50 690 300 30', '0 0.2 0.4')}1 g ${line(60, 700, 'White on dark.')} 0 g ${line(60, 650, 'Underlined.')} 60 648 80 0.6 re f ${line(60, 600, 'In a frame.')} 50 590 200 30 re 52 592 196 26 re f* 50 540 200 30 re S ${line(60, 550, 'In a box.')} /Fm Do`;
  const { blocks, hiddenParts } = await read([content], { objects: [form(line(60, 450, 'In a part.'))], resources: '/XObject << /Fm 10 0 R >>' });
  assert.deepEqual([blocks.map(({ text }) => text).join(' '), hiddenParts], ['White on dark. Underlined. In a frame. In a box. In a part.', 0]);
});

const picture = (more = ''): string => `<< /Type /XObject /Subtype /Image /Width 900 /Height 900 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode ${more} /Length 3 >>\nstream\nabc\nendstream`;
test('text on or under what nobody can tell is taken, and an approver is told', async () => {
  const objects = [picture(), picture('/SMask 10 0 R')];
  const resources = '/XObject << /Im 10 0 R /Through 11 0 R >>';
  const { blocks, unreadStyles, hiddenParts, pictures } = await read([`q 300 0 0 40 50 690 cm /Im Do Q 1 g ${line(60, 700, 'White on a picture.')} 0 g ${line(60, 600, 'Under one that lets through.')} q 300 0 0 40 50 590 cm /Through Do Q`], { objects, resources });
  assert.deepEqual([blocks.map(({ text }) => text).join(' '), unreadStyles, hiddenParts, pictures], ['White on a picture. Under one that lets through.', 2, 0, 2]);
});

test('a font that says another letter than it draws is told of', async () => {
  const objects = ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /Differences [97 /b /c] >> /ToUnicode 11 0 R >>', '<< /Length 118 >>\nstream\n/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 beginbfchar <61> <0078> endbfchar endcmap end end      \nendstream'];
  const { unreadStyles, blocks } = await read(['BT /D 11 Tf 60 650 Td (a) Tj ET\n'], { objects, fonts: '/D 10 0 R' });
  assert.deepEqual([unreadStyles, blocks[0]?.text], [1, 'x']);
});

test('a page without text is a picture, and a file of such pages has no text', async () => {
  const options = { objects: [picture()], resources: '/XObject << /Im 10 0 R >>' };
  const scan = 'q 600 0 0 800 0 0 cm /Im Do Q';
  await assert.rejects(async () => read([scan, scan], options), reasonIs('no_text'));
  assert.equal((await read([line(60, 700, 'One.'), scan, '0 0 9 9 re f'], options)).pictures, 2);
  // The text a program put behind a scanned page is not seen by anybody.
  await assert.rejects(async () => read([`3 Tr ${S} 0 Tr ${scan}`], options), reasonIs('no_text'));
});

test('text at another angle is read by itself, and a turned page as it is seen', async () => {
  assert.deepEqual(await linesOf([lines(60, 700, ['All of this is level.']) + 'BT /F 40 Tf 0.7071 0.7071 -0.7071 0.7071 200 200 Tm (DRAFT) Tj ET\n']), ['All of this is level.', 'DRAFT']);
  assert.deepEqual(await linesOf(['BT /F 11 Tf 0 1 -1 0 100 100 Tm (First line.) Tj ET\nBT /F 11 Tf 0 1 -1 0 160 100 Tm (Second line.) Tj ET\n'], { page: '/Rotate 90' }), ['First line.', 'Second line.']);
});

test('forms that are filled in, notes and files within the file are counted', async () => {
  const objects = ['<< /Type /Annot /Subtype /Text /Rect [10 10 20 20] /Contents (SECRET) >>', '<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /V (SECRET) /Rect [10 40 90 60] >>', '<< /Type /Annot /Subtype /Link /Rect [10 40 90 60] /A << /S /URI /URI (http://nowhere.example) >> >>', '<< /Type /Filespec /F (a.exe) /EF << /F 14 0 R >> >>', '<< /Length 1 >>\nstream\nx\nendstream'];
  const { blocks, hiddenParts, pictures } = await read([line(60, 700, 'Seen.')], { objects, page: '/Annots [10 0 R 11 0 R 12 0 R]', catalog: '/AcroForm << /Fields [11 0 R] >> /Names << /EmbeddedFiles << /Names [(a.exe) 13 0 R] >> >> /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >>' });
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts, pictures], [['Seen.'], 2, 1]);
});

const LOCKED = '/Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f> /U <000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f> >> /ID [<00> <00>]';
test('a locked file is refused as locked, and a damaged one as damaged', async () => {
  await assert.rejects(async () => read([S], { trailer: LOCKED }), reasonIs('locked'));
  const whole = pdf([line(60, 700, 'x')]);
  await assert.rejects(async () => extractFile(new TextEncoder().encode('%PDF-1.7\nnothing'), 'pdf', 1000), reasonIs('malformed'));
  await assert.rejects(async () => extractFile(whole.slice(0, 200), 'pdf', 1000), reasonIs('malformed'));
});

test('a page of which a part cannot be read is refused, and never given without it', async () => {
  const huge = { objects: ['<< /Type /XObject /Subtype /Image /Width 60000 /Height 60000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\nstream\nabc\nendstream'], resources: '/XObject << /Im 10 0 R >>' };
  // What the library gives in pieces is given before it comes to the fault.
  const much = line(60, 700, 'Entry is free.').repeat(900);
  for (const content of [`${line(60, 700, 'Entry is free.')} /Im Do`, `${much} /Im Do ${line(60, 600, 'Except on Sundays.')}`, `${much} /Nothere Do ${line(60, 600, 'Except on Sundays.')}`]) await assert.rejects(async () => read([line(60, 700, 'First.'), content], huge), reasonIs('malformed'));
});

test('a file whose parts lead round in circles ends', { timeout: 30_000 }, async () => {
  const circle = { objects: [form(`${S} /Fm Do`).replace('/F 3 0 R >>', '/F 3 0 R >> /XObject << /Fm 10 0 R >>')], resources: '/XObject << /Fm 10 0 R >>' };
  await read(['/Fm Do'], circle).then(({ blocks }) => assert.ok(blocks.length < 100), (error: unknown) => assert.ok(reasonIs('malformed')(error) || reasonIs('no_text')(error), String(error)));
  const text = Buffer.from(pdf([S])).toString('latin1').replace(/\/Kids \[[^\]]*\]/, (kids) => '/Kids [2 0 R]'.padEnd(kids.length));
  await assert.rejects(async () => extractFile(new Uint8Array(Buffer.from(text, 'latin1')), 'pdf', 1000), reasonIs('malformed'));
});

const known = async (...given: Parameters<typeof pdf>): Promise<readonly [string[], number, number]> => (({ blocks, hiddenParts, unreadStyles }) => [blocks.map(({ text }) => text), hiddenParts, unreadStyles] as const)(await read(...given));

test('lines that differ in a figure are no heads of pages: the fee of each card is said', async () => {
  const card = (name: string, fee: number): string => line(60, 780, `${name} card`) + line(60, 740, 'Ask for it at any branch of ours.') + line(60, 700, `Annual fee: ${fee} SAR.`);
  assert.deepEqual(await known([card('Classic', 100), card('Gold', 500)]), [['Classic card', 'Ask for it at any branch of ours.', 'Annual fee: 100 SAR.', 'Gold card', 'Ask for it at any branch of ours.', 'Annual fee: 500 SAR.'], 0, 0]);
  // The same fee of two cards is said of both.
  assert.deepEqual((await linesOf([card('Classic', 100), card('Gold', 100), card('Blue', 100)])).filter((text) => text.startsWith('Annual')).length, 3);
  // Rows of a table over several pages, of which some are the same.
  const rows = Array.from({ length: 60 }, (_, index) => [`Model ${index + 1}`, `${index % 20 === 19 ? 5 : 10 * index} SAR`]);
  const lines = await linesOf([0, 20, 40].map((from) => grid(rows.slice(from, from + 20), 780, [60, 300])));
  assert.deepEqual(lines, rows.map((cells) => cells.join('; ')));
});

test('a head of every page is said once and counted, also where it names the page', async () => {
  const page = (number: number, text: string): string => line(60, 780, 'Terms of the shop') + line(60, 600, text) + line(60, 585, `${text} It holds for all.`) + line(60, 20, `Fees 2026, page ${number} of 2`);
  assert.deepEqual(await known([page(1, 'One.'), page(2, 'Two.')]), [['Terms of the shop', 'Fees 2026, page 1 of 2', 'One.', 'One. It holds for all.', 'Two.', 'Two. It holds for all.'], 2, 0]);
  // Rooms are not pages.
  assert.deepEqual((await linesOf([1, 2, 3].map((room) => line(60, 780, `Room ${room}`) + line(60, 600, 'It has a view.')))).filter((text) => text.startsWith('Room')), ['Room 1', 'Room 2', 'Room 3']);
});

test('a mark above the line is never put to the figure before it', async () => {
  const wide = 11 * 0.5;
  for (const rise of [3, 4, 5, 6]) {
    const marked = seen(60, 700, 'SAR 100') + seen(60 + 7 * wide, 700 + rise, '1', 6) + seen(60 + 7 * wide + 3, 700, ' per card');
    assert.deepEqual(await known([marked]), [['SAR 100 ¹ per card'], 0, 1], `raised by ${rise}`);
  }
  assert.deepEqual(await known([seen(60, 700, '30 m') + seen(60 + 4 * wide, 704, '2', 6) + seen(60 + 4 * wide + 3, 700, ' and CO') + seen(60 + 11 * wide + 3, 698, '2', 6)]), [['30 m² and CO₂'], 0, 0]);
  const arabicLine = arabic(500, 700, 'الرسوم 100') + seen(500 - 10 * wide - 4, 704, '1', 6);
  assert.deepEqual(await linesOf([arabicLine]), ['الرسوم 100 ¹']);
  // Small lines beside a large figure are not mixed with each other.
  assert.deepEqual((await linesOf([line(60, 700, '100', 40) + line(130, 712, 'SAR', 9) + line(130, 700, 'monthly', 9)])).join(' ').includes('SmA'), false);
});

test('what is struck through is left out and counted, a word in part as a whole', async () => {
  const text = (rule: string): string => `${seen(60, 700, 'price 500 SAR 800 SAR')}${rule} f\n`;
  assert.deepEqual(await known([text('93 703 38 0.6 re')]), [['price 800 SAR'], 1, 0]);
  assert.deepEqual(await known([text('99 703 32 0.6 re')]), [['price 800 SAR'], 1, 1]);
  // A line that goes far beyond the text need not be about it.
  assert.deepEqual(await known([text('10 703 500 0.6 re')]), [['price 500 SAR 800 SAR'], 0, 1]);
});

test('rows of a table without lines are not put together where they hold figures', async () => {
  const rows = [['Plan', 'Period', 'Price'], ['Basic', 'Monthly', '10'], ['', 'Yearly', '100'], ['Plus', 'Monthly', '20'], ['', 'Yearly', '200']];
  const { blocks, unreadStyles } = await read([rows.map((cells, row) => cells.map((text, column) => (text === '' ? '' : line([60, 200, 330][column] as number, 700 - 16 * row, text))).join('')).join('')]);
  // Nor do they say which rows name the columns, or which of the rows a label at the side stands for: labels are told by themselves below the table.
  const as = (lines: readonly string[]): readonly unknown[] => [lines, 2];
  assert.deepEqual([blocks.map(({ text }) => text), unreadStyles], as(['Plan; Period; Price', '–; Monthly; 10', '–; Yearly; 100', '–; Monthly; 20', '–; Yearly; 200', 'Basic; Plus']));
  // Lines that part groups of rows do not make one row of each group.
  const ruled = [710, 690, 650].map((y) => `60 ${y} 340 0.5 re f\n`).join('');
  assert.deepEqual((await linesOf([ruled + grid([['Card', 'Fee', 'Limit'], ['Blue', '25', '5000'], ['Green', '40', '9000'], ['Red', '50', '100']], 700)])), ['Card: Blue; Fee: 25; Limit: 5000', 'Card: Green; Fee: 40; Limit: 9000', 'Card: Red; Fee: 50; Limit: 100']);
});

const uprights = (xs: readonly number[], top: number, bottom: number): string => xs.map((x) => `${x} ${bottom} 0.5 ${top - bottom} re f\n`).join('');
test('a cell between lines that goes over several columns ends the names, and so does a figure between two columns', async () => {
  const frame = [715, 695, 675, 655].map((y) => `50 ${y} 350 0.5 re f\n`).join('') + uprights([50, 190, 400], 715, 655) + uprights([320], 715, 695) + uprights([320], 675, 655);
  assert.deepEqual(await linesOf([frame + grid([['Fee', 'Classic', 'Gold']]) + line(60, 680, 'Annual') + line(300, 680, '100') + plain([['Late', '5', '6']], 660)]), ['Fee; Classic; Gold', 'Annual … 100', 'Late; 5; 6']);
  // Without lines nobody can say what a figure between two columns is of.
  assert.equal((await read([grid([['Fee', 'Classic', 'Gold'], ['Late', '5', '6'], ['Other', '7', '8']]) + line(60, 640, 'Annual') + line(212, 640, '100')])).unreadStyles, 1);
});

test('names of columns hold for their own table, also where the next one stands right below it or on the next page', async () => {
  const cards = [['Card', 'Fee'], ['Blue', '25'], ['Green', '40']];
  const rooms = [['Room', 'Price'], ['Sea', '300'], ['Garden', '200']];
  const expected = ['Card: Blue; Fee: 25', 'Card: Green; Fee: 40', 'Room: Sea; Price: 300', 'Room: Garden; Price: 200'];
  assert.deepEqual(await linesOf([grid(cards) + grid(rooms, 605)]), expected);
  assert.deepEqual(await linesOf([grid(cards, 120), grid(rooms, 760)]), expected);
  // Behind a gap, and without names of its own.
  assert.deepEqual((await linesOf([grid(cards) + plain(rooms.slice(1), 605)])).slice(2), ['Sea; 300', 'Garden; 200']);
  // Rows that go on over the page: whether the names hold there, the file does not say.
  assert.deepEqual(await known([grid(cards, 120), plain(rooms.slice(1), 760)]), [['Card: Blue; Fee: 25', 'Card: Green; Fee: 40', 'Sea; 300', 'Garden; 200'], 0, 1]);
});

test('two figures side by side stay two, and a sign before one stays', async () => {
  assert.deepEqual(await linesOf([line(60, 700, '1') + line(90, 700, '500 SAR') + line(60, 660, 'This is a line of text.')]), ['1; 500 SAR', 'This is a line of text.']);
  assert.deepEqual(await linesOf([line(60, 700, 'Changes:') + line(60, 680, '- 50 SAR')]), ['Changes:', '- 50 SAR']);
});

test('a figure at the start of a line begins an item only where a sentence is over or a list goes on', async () => {
  const wrapped = ['Large appliances are placed in the room you choose. Installation of an oven costs SAR', '180. Old appliances are taken away for SAR 50 each when you ask at the time of the order.', 'We do not move furniture.'];
  assert.deepEqual(await linesOf([lines(60, 700, wrapped)]), [wrapped.join(' ')]);
  const items = ['1. The least balance is SAR 1,000 and a charge of SAR 25 is made in each month it is not', '2. Two payments a month are free', '3. The account ends after 24 months'];
  assert.equal((await read([lines(60, 700, ['The terms are these:', ...items])])).blocks.filter(({ line: of }) => of?.kind === 'item').length, 3);
});

test('a sign and a percent beside a figure in Arabic stand where they are read', async () => {
  const said = ['خصم -10%', 'خصم 15%'];
  assert.deepEqual(await linesOf([said.map((text, index) => arabic(540, 700 - 40 * index, text)).join('')]), said);
});
