import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { MAX_PASSAGE, passagesOf, sentencesOf } from '../src/chunk.js';
import { decodeBytes } from '../src/extract/decode.js';
import { extract, formatOfName, formatOfType, type Format } from '../src/extract/index.js';
import { reasonIs } from './reason.js';

const read = async (text: string, format: Format) => extract(text, format, DEFAULT_KNOWLEDGE_LIMITS);
const textOf = async (text: string, format: Format): Promise<string> => (await read(text, format)).blocks.map((block) => block.text).join('\n');

test('a page gives its headings and the text a visitor sees', async () => {
  const { title, blocks } = await read('<!doctype html><html><head><title> Opening &amp; closing </title></head><body><h1>Hours</h1><p>We open at <b>9:00</b>.<p>We close at 17:00.<ul><li>Friday: closed<li>Saturday: 10–14</ul><table><tr><th>Day<th>Until<tr><td>Monday<td>18:00</table></body>', 'html');
  assert.equal(title, 'Opening & closing');
  assert.deepEqual(blocks.map(({ level, text }) => [level, text]), [[1, 'Hours'], [undefined, 'We open at 9:00.'], [undefined, 'We close at 17:00.'], [undefined, 'Friday: closed'], [undefined, 'Saturday: 10–14'], [undefined, 'Day Until'], [undefined, 'Monday 18:00']]);
});

const HIDDEN = {
  'a comment': '<!-- SECRET -->', 'a script': '<script>SECRET</script>', 'a script with an odd end': '<script>var a="</scr"+"ipt>"; SECRET</script >', 'a style': '<style>p{content:"SECRET"}</style>', 'a template': '<template><p>SECRET</p></template>',
  'a hidden element': '<div hidden><p>SECRET</p></div>', 'a hidden element in capitals': '<DIV HIDDEN="">SECRET</DIV>', 'an element for no reader': '<span aria-hidden="true">SECRET</span>',
  'no display': '<p style="display : none">SECRET</p>', 'an important rule': "<p style='color:red;DISPLAY:NONE !important'>SECRET</p>", 'a rule with entities': '<p style="display&#58;none">SECRET</p>', 'a rule with a comment': '<p style="display:/**/none">SECRET</p>',
  'no visibility': '<p style="visibility:hidden">SECRET</p>', 'no opacity': '<p style="opacity:0">SECRET</p>', 'no size': '<p style="font-size:0px">SECRET</p>', 'off the screen': '<p style="position:absolute;left:-9999px">SECRET</p>', 'indented away': '<p style="text-indent:-5000px">SECRET</p>',
  'a deep child': '<div style="display:none"><ul><li><b>SECRET</b></li></ul></div>', 'an attribute': '<p title="SECRET" data-x="SECRET">seen</p>', 'a picture': '<svg><text>SECRET</text></svg>', 'a frame': '<iframe>SECRET</iframe>', 'a link that runs': '<a href="javascript:SECRET">seen</a>', 'a link that carries': '<a href="data:text/html,SECRET">seen</a>',
  'menus': '<nav>SECRET</nav>', 'a comment that never ends': 'x<!-- SECRET', 'a declaration': '<?php SECRET ?>',
};
for (const [what, html] of Object.entries(HIDDEN)) {
  test(`hidden text of a page is not taken: ${what}`, async () => {
    const text = await textOf(`<body><p>Before</p>${html}${what.includes('never ends') ? '' : '<p>After</p>'}</body>`, 'html');
    assert.ok(!text.includes('SECRET'), text);
    assert.ok(text.includes('Before') && (what.includes('never ends') || text.includes('After')), text);
  });
}

test('a figure with a zero and a small shift hide nothing', async () => {
  assert.match(await textOf('<p style="opacity:0.8;left:-10px;font-size:0.9em;height:0.5em">seen</p>', 'html'), /seen/);
});

test('hidden text of Markdown is not taken, and markup gives its words', async () => {
  const text = await textOf('# Title #\n\nSee [the *fees*](javascript:SECRET "SECRET") now.\n<!-- SECRET\nSECRET -->\n<script>SECRET</script>\n\n| Item | Price |\n|---|---|\n| **Copy** | 5 |\n\n- one\n- two < three\n\n![a picture](https://x.example/SECRET.png)', 'markdown');
  assert.equal(text, 'Title\nSee the fees now.\nItem | Price\nCopy | 5\none\ntwo < three\na picture');
});

test('characters nobody sees are taken out and counted', async () => {
  const { blocks, unseenCharacters } = await read('pay\u200bment is \u202eeerf\u202c\u2066\u00ad for all\u{e0041}\u{e0042}', 'text');
  assert.deepEqual([blocks[0]?.text, unseenCharacters], ['payment is eerf for all', 7]);
});

test('records of JSON and CSV say each field by its name', async () => {
  assert.equal(await textOf(JSON.stringify({ rooms: [{ roomType: 'Suite', price: 120, tags: ['quiet', 'sea'], detail: { max_guests: 3 } }] }), 'json'), 'rooms – room Type: Suite; price: 120\ntags: quiet, sea\ndetail – max guests: 3');
  assert.equal(await textOf('\ufeffName;Fee\r\n"Copy; ""stamped""\nsecond line";5\r\n;\r\nPlain;=1+1\r\n', 'csv'), 'Name: Copy; "stamped" second line; Fee: 5\nName: Plain; Fee: =1+1');
});

test('what cannot be read is refused with its reason', async () => {
  for (const name of ['a.pdf', 'a.docx', 'a.doc', 'a', 'a.exe', 'a.md.zip']) assert.throws(() => formatOfName(name), reasonIs('format_unsupported'), name);
  assert.throws(() => formatOfType('application/pdf'), reasonIs('type_refused'));
  assert.throws(() => formatOfType('image/svg+xml'), reasonIs('type_refused'));
  assert.deepEqual(formatOfType('Text/HTML; Charset="windows-1256"'), { format: 'html', charset: 'windows-1256' });
  for (const [text, format, reason] of [['%PDF-1.7 abc', 'text', 'format_unsupported'], ['PK\u0003\u0004', 'markdown', 'format_unsupported'], ['caf\ufffd', 'text', 'encoding_broken'], ['a\u0000b', 'text', 'encoding_broken'], ['{"a":', 'json', 'malformed'], ['{}', 'json', 'no_text'], ['a,b\n"c', 'csv', 'malformed'], ['   \n ', 'text', 'no_text'], ['<!-- x -->', 'html', 'no_text']] as const) {
    await assert.rejects(read(text, format), reasonIs(reason), text);
  }
});

test('bytes are read in the encoding that is named, and never guessed', () => {
  assert.equal(decodeBytes(Uint8Array.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]), 'windows-1256'), 'مرحبا');
  assert.equal(decodeBytes(new TextEncoder().encode('<meta charset="utf-8">é')), '<meta charset="utf-8">é');
  assert.throws(() => decodeBytes(Uint8Array.from([0xe3, 0xd1])), reasonIs('encoding_broken'));
  assert.throws(() => decodeBytes(new TextEncoder().encode('a'), 'x-unknown'), reasonIs('encoding_unknown'));
  assert.throws(() => decodeBytes(new TextEncoder().encode('%PDF-1.4'), 'utf-8'), reasonIs('format_unsupported'));
});

test('a document built to be slow or deep is refused or read in one pass, and others get their turn', async () => {
  const big = 1_900_000;
  const fill = (part: string): string => part.repeat(Math.floor(big / part.length));
  await assert.rejects(read(fill('<div>'), 'html'), reasonIs('too_deep'));
  await assert.rejects(read(fill('[').slice(0, 5000) + fill(']').slice(0, 5000), 'json'), reasonIs('too_deep'));
  await assert.rejects(read('x'.repeat(2_000_001), 'text'), reasonIs('too_large'));
  await assert.rejects(read(fill('word '), 'text'), reasonIs('too_large'));
  const slow: readonly (readonly [string, Format])[] = [
    [fill('<'), 'html'], [fill('</b>'), 'html'], [fill('<a "'), 'html'], [fill('<a b="'), 'html'], [fill('<!--'), 'html'], [fill('<script>'), 'html'], [fill('&#'), 'html'], [fill('<p style="'), 'html'], [fill('<br a=b '), 'html'],
    [`# ${fill('#')}x`, 'markdown'], [fill('['), 'markdown'], [fill('[a]('), 'markdown'], [fill('<script '), 'markdown'], [fill('**'), 'markdown'], [`| ${fill(' ')}x`, 'markdown'], [fill('"a'), 'csv'], [fill(' "'), 'csv'], [fill('a.'), 'text'],
  ];
  for (const [text, format] of slow) {
    let turns = 0;
    const started = performance.now();
    await extract(text, format, { ...DEFAULT_KNOWLEDGE_LIMITS, maxSourceCharacters: big * 2 }, async () => void (turns += 1)).catch((error: unknown) => assert.ok((error as { code?: string }).code === 'validation_failed', String(error)));
    const took = performance.now() - started;
    assert.ok(took < 5000, `${format} ${text.slice(0, 12)} took ${took} ms`);
  }
});

test('the work on a long document gives way', async () => {
  let turns = 0;
  await extract('<p>some words here</p>'.repeat(10_000), 'html', DEFAULT_KNOWLEDGE_LIMITS, async () => void (turns += 1));
  assert.ok(turns >= 5, String(turns));
});

test('a passage is no longer than what is quoted, ends with a sentence and knows its headings', () => {
  const sentence = 'This sentence says something about a thing. ';
  const passages = passagesOf([{ level: 1, text: 'A' }, { level: 2, text: 'B' }, { text: sentence.repeat(40).trim() }, { level: 2, text: 'C' }, { text: 'Short one' }, { text: 'Short two' }, { text: '😀'.repeat(700) }], 100);
  assert.ok(passages.every(({ text }) => text.length <= MAX_PASSAGE && text.isWellFormed()));
  assert.ok(passages.filter(({ heading }) => heading === 'A › B').every(({ text }) => text.endsWith('.')));
  assert.ok(passages.some(({ heading, text }) => heading === 'A › C' && text === 'Short one. Short two'));
  assert.deepEqual(sentencesOf('It costs 1.5 a day, e.g. on Monday. Is it so? نعم؟ لا.'), ['It costs 1.5 a day, e.g. on Monday.', 'Is it so?', 'نعم؟', 'لا.']);
  assert.throws(() => passagesOf(Array.from({ length: 30 }, () => ({ text: 'x'.repeat(500) })), 10), reasonIs('too_many_passages'));
});
