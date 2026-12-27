import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { MAX_PASSAGE, passagesOf, unitsOf } from '../src/chunk.js';
import { sentencesOf } from '../src/text/sentences.js';
import { decodeBytes } from '../src/extract/decode.js';
import { extract, type TextFormat as Format } from '../src/extract/index.js';
import { formatOfName, formatOfType } from '../src/reading/names.js';
import { spent, within } from './machine.js';
import { reasonIs } from './reason.js';

const read = async (text: string, format: Format) => extract(text, format, DEFAULT_KNOWLEDGE_LIMITS);
const textOf = async (text: string, format: Format): Promise<string> => (await read(text, format)).blocks.map((block) => block.text).join('\n');

test('a page gives its headings and the text a visitor sees', async () => {
  const { title, blocks } = await read('<!doctype html><html><head><title> Opening &amp; closing </title></head><body><h1>Hours</h1><p>We open at <b>9:00</b>.<p>We close at 17:00.<ul><li>Friday: closed<li>Saturday: 10–14</ul><table><tr><th>Day<th>Until<tr><td>Monday<td>18:00</table></body>', 'html');
  assert.equal(title, 'Opening & closing');
  assert.deepEqual(blocks.map(({ level, text }) => [level, text]), [[1, 'Hours'], [undefined, 'We open at 9:00.'], [undefined, 'We close at 17:00.'], [undefined, 'Friday: closed'], [undefined, 'Saturday: 10–14'], [undefined, 'Day: Monday; Until: 18:00']]);
});

test('a sentence belongs to the list after it and not to the table after that list', async () => {
  const { blocks } = await read('<p>We do not cover:</p><ul><li>water</li></ul><table><tr><th>Card<th>Fee<tr><td>Blue<td>25</table>', 'html');
  assert.deepEqual(blocks.map(({ line }) => line?.lead), [undefined, 'We do not cover:', '']);
});

const HIDDEN = {
  'a comment': '<!-- SECRET -->', 'a script': '<script>SECRET</script>', 'a script with an odd end': '<script>var a="</scr"+"ipt>"; SECRET</script >', 'a style': '<style>p{content:"SECRET"}</style>', 'a template': '<template><p>SECRET</p></template>',
  'a hidden element': '<div hidden><p>SECRET</p></div>', 'a hidden element in capitals': '<DIV HIDDEN="">SECRET</DIV>', 'an element for no reader': '<span aria-hidden="true">SECRET</span>',
  'no display': '<p style="display : none">SECRET</p>', 'an important rule': "<p style='color:red;DISPLAY:NONE !important'>SECRET</p>", 'a rule with entities': '<p style="display&#58;none">SECRET</p>', 'a rule with a comment': '<p style="display:/**/none">SECRET</p>',
  'no visibility': '<p style="visibility:hidden">SECRET</p>', 'no opacity': '<p style="opacity:0">SECRET</p>', 'no size': '<p style="font-size:0px">SECRET</p>', 'off the screen': '<p style="position:absolute;left:-9999px">SECRET</p>', 'indented away': '<p style="text-indent:-5000px">SECRET</p>',
  'a deep child': '<div style="display:none"><ul><li><b>SECRET</b></li></ul></div>', 'an attribute': '<p title="SECRET" data-x="SECRET">seen</p>', 'a picture': '<svg><text>SECRET</text></svg>', 'a frame': '<iframe>SECRET</iframe>', 'a link that runs': '<a href="javascript:SECRET">seen</a>', 'a link that carries': '<a href="data:text/html,SECRET">seen</a>',
  'very long attributes': `<div data-a="${'x'.repeat(20_100)}" hidden>SECRET</div>`, 'space before an equals sign': `<div style${' '.repeat(30)}="display:none">SECRET</div>`, 'space behind an equals sign, and an end within quotes': `<span title=${' '.repeat(30)}">" hidden>SECRET</span>`, 'an attribute behind a slash': '<div/x/hidden>SECRET</div>', 'attributes without space': '<div title="a"hidden>SECRET</div>', 'a second style': '<div style="display:none" style="">SECRET</div>',
  'an escape in a style': '<div style="display:n\\6fne">SECRET</div>', 'an escape in a name': '<div style="d\\isplay:none">SECRET</div>', 'a style of great length': `<div style="${'a:b;'.repeat(2000)}display:none">SECRET</div>`, 'a value from elsewhere': '<div style="display:block;opacity:var(--x)">SECRET</div>',
  'the end of another element': '<p>seen</p><span><div hidden>first</span>SECRET</div>', 'the end of a paragraph around it': '<p><div hidden>a</p>SECRET</div>', 'the end of a table that is not open there': '<div hidden><table></div>SECRET</table></div>', 'an element that comes back': '<p><b hidden>x</p><p>SECRET</b></p>', 'one that comes back behind another': '<span><b hidden>x</span>SECRET</b>',
  'a script in a script': '<script><!--<script></script>SECRET</script>', 'a script in a comment that ended': '<script><!-- <script> --></script><div hidden>SECRET</div>', 'a tag that never ends': 'seen <a title="SECRET',
  'no colour': '<div style="color:transparent">SECRET</div>', 'hardly any colour': '<div style="color:rgba(0,0,0,.05)">SECRET</div>', 'white on white': '<div style="color:#fff">SECRET</div>', 'the colour of its ground': '<div style="background-color:#112233;color:rgb(17, 34, 51)">SECRET</div>', 'an old colour': '<font color="FFFFFF">SECRET</font>', 'a colour written in an uncommon way': '<div style="color:hsl(0 0% 100%)">SECRET</div>',
  'one pixel high': '<div style="font-size:1px">SECRET</div>', 'the short form of a font': '<div style="font:0/0 a">SECRET</div>', 'a hundredth of it': '<div style="opacity:.01">SECRET</div>', 'a little to the left': '<div style="position:absolute;left:-99em">SECRET</div>', 'a screen to the right': '<div style="position:fixed;left:100vw">SECRET</div>',
  'cut away': '<div style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(1px,1px,1px,1px)">SECRET</div>', 'cut to a shape': '<div style="clip-path:circle(0)">SECRET</div>', 'content that is not shown': '<div style="content-visibility:hidden">SECRET</div>', 'made small': '<div style="transform:scale(0.01)">SECRET</div>', 'moved by a transformation': '<div style="transform:translateX(-200%)">SECRET</div>', 'behind the page': '<div style="position:absolute;z-index:-1">SECRET</div>', 'a filter': '<div style="filter:opacity(0)">SECRET</div>', 'no lines': '<div style="line-height:0">SECRET</div>',
  'a name for screen readers': '<span class="a sr-only">SECRET</span>', 'a part that opens later': '<div popover>SECRET</div>',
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
  assert.equal(text, 'Title\nSee the fees now.\nItem: Copy; Price: 5\none\ntwo < three\na picture');
});

test('characters nobody sees are taken out and counted', async () => {
  const { blocks, unseenCharacters } = await read('pay\u200bment is \u202eeerf\u202c\u2066\u00ad for all\u{e0041}\u{e0042}', 'text');
  assert.deepEqual([blocks[0]?.text, unseenCharacters], ['payment is eerf for all', 7]);
});

test('records of JSON and CSV say each field by its name', async () => {
  assert.equal(await textOf(JSON.stringify({ rooms: [{ roomType: 'Suite', price: 120, tags: ['quiet', 'sea'], detail: { max_guests: 3 } }] }), 'json'), 'rooms – room Type: Suite; price: 120\ntags: quiet, sea\ndetail – max guests: 3');
  assert.equal(await textOf('\ufeffName;Fee\r\n"Copy; ""stamped""\nsecond line";5\r\nPlain;7\r\n', 'csv'), 'Name: Copy; "stamped" second line; Fee: 5\nName: Plain; Fee: 7');
  // A formula is no value of the kind above it, and is said as it stands.
  assert.equal(await textOf('Name;Fee\nCopy;5\nPlain;=1+1\n', 'csv'), 'Name: Copy; Fee: 5\nPlain; =1+1');
  // Behind an empty row, a title or a row of other fields may stand another table. A title above the names is a sentence, and a figure with a comma is one figure.
  for (const between of [';', '', 'Rooms', 'Rooms;Price;Tax']) assert.ok((await textOf(`Fees 2026\nName;Fee\nCopy;1,500\n${between}\nSea;1,200\n`, 'csv')).endsWith('Sea; 1,200'), between);
  assert.equal(await textOf('Fees 2026\nName;Fee\nCopy;1,500\nSea;1,200\n', 'csv'), 'Fees 2026\nName: Copy; Fee: 1,500\nName: Sea; Fee: 1,200');
  assert.equal(await textOf('Blue;25\nGreen;40\n', 'csv'), 'Blue; 25\nGreen; 40');
});

test('what cannot be read is refused with its reason', async () => {
  for (const name of ['a.doc', 'a.docm', 'a.xls', 'a.ppt', 'a.odt', 'a.rtf', 'a.eml', 'a.png', 'a.constructor', 'a', 'a.exe', 'a.md.zip']) assert.throws(() => formatOfName(name), reasonIs('format_unsupported'), name);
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
    const started = spent();
    await extract(text, format, { ...DEFAULT_KNOWLEDGE_LIMITS, maxSourceCharacters: big * 2 }, async () => void (turns += 1)).catch((error: unknown) => assert.ok((error as { code?: string }).code === 'validation_failed', String(error)));
    const took = spent() - started;
    assert.ok(within(took, 5000), `${format} ${text.slice(0, 12)} took ${took} ms`);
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
  assert.ok(passages.some(({ heading, text }) => heading === 'A › C' && text === 'Short one.\n\nShort two'));
  assert.deepEqual(sentencesOf('It costs 1.5 a day, e.g. on Monday. Is it so? نعم؟ لا.'), ['It costs 1.5 a day, e.g. on Monday.', 'Is it so?', 'نعم؟', 'لا.']);
  assert.throws(() => passagesOf(Array.from({ length: 30 }, () => ({ text: 'x'.repeat(500) })), 10), reasonIs('too_many_passages'));
});

const ITEMS = ['Water damage to the frame', 'Damage from a fall during transport by the buyer', 'Theft or loss of the product after it was handed over', 'Wear of covers, cushions, cables and other soft parts', 'Repairs by a workshop that we did not appoint', 'Damage by power surges or a wrong voltage at home', 'Scratches that do not change how it works', 'Batteries older than six months from the day of sale', 'Accessories given free of charge with an order', 'Products bought at an auction', 'Pest damage in wooden furniture'];
const LISTS = {
  markdown: `# Terms\n\n## Repairs\n\nWe repair at no cost. The following is not covered:\n\n${ITEMS.map((item) => `- ${item}`).join('\n')}\n`,
  html: `<h1>Terms</h1><h2>Repairs</h2><p>We repair at no cost. The following is not covered:</p><ul>${ITEMS.map((item) => `<li>${item}`).join('')}</ul>`,
  text: `Repairs\n\nWe repair at no cost. The following is not covered:\n${ITEMS.map((item) => `- ${item}`).join('\n')}`,
};
for (const [format, text] of Object.entries(LISTS)) {
  test(`an item of a list never stands without the sentence before the list: ${format}`, async () => {
    const passages = passagesOf((await read(text, format as Format)).blocks, 100);
    assert.ok(passages.length > 1, 'the list is longer than one passage');
    for (const item of ITEMS) {
      const holding = passages.filter((passage) => passage.text.includes(item));
      assert.equal(holding.length, 1, item);
      assert.match(holding[0]?.text ?? '', /The following is not covered:\n- /);
      assert.ok(unitsOf(holding[0]?.text as string).includes(`The following is not covered: ${item}`) || holding[0]?.text.startsWith('We repair') || format === 'text', item);
      if (format !== 'text') assert.equal(holding[0]?.heading, 'Terms › Repairs');
    }
    assert.ok(passages.every((passage) => passage.text.length <= MAX_PASSAGE));
  });
}

test('an item under an item is told with it', async () => {
  for (const [format, text] of [
    ['markdown', 'We do not cover:\n\n- Electrical parts:\n  - cables\n  - plugs\n- Glass'], ['html', '<p>We do not cover:<ul><li>Electrical parts:<ul><li>cables<li>plugs</ul><li>Glass</ul>'],
  ] as const) {
    const [passage] = passagesOf((await read(text, format)).blocks, 10);
    assert.equal(passage?.text, 'We do not cover:\n- Electrical parts:\n  - cables\n  - plugs\n- Glass', format);
    assert.deepEqual(unitsOf(passage?.text as string), ['We do not cover: Electrical parts:', 'We do not cover: Electrical parts: cables', 'We do not cover: Electrical parts: plugs', 'We do not cover: Glass']);
  }
});

const ROWS = Array.from({ length: 24 }, (_, index) => [`Plan ${index + 1}`, `${10 + index} AED`, `${40 + index} AED`]);
const TABLES = {
  markdown: `# Plans\n\nPrices without tax:\n\n| Plan | Monthly fee | Transfer fee |\n|---|---|---|\n${ROWS.map((row) => `| ${row.join(' | ')} |`).join('\n')}`,
  'markdown without edges': `# Plans\n\nPrices without tax:\n\nPlan | Monthly fee | Transfer fee\n--- | --- | ---\n${ROWS.map((row) => row.join(' | ')).join('\n')}`,
  html: `<h1>Plans</h1><p>Prices without tax:</p><table><thead><tr><th>Plan<th>Monthly fee<th>Transfer fee</thead>${ROWS.map((row) => `<tr><td>${row.join('</td><td><p>')}</td></tr>`).join('')}</table>`,
  'html whose names are bold': `<h1>Plans</h1><p>Prices without tax:</p><table><tr><td><b>Plan</b><td><strong>Monthly fee</strong><td><b>Transfer fee</b>${ROWS.map((row) => `<tr><td>${row.join('<td>')}`).join('')}</table>`,
  csv: `Plan;Monthly fee;Transfer fee\n${ROWS.map((row) => row.join(';')).join('\n')}`,
};
for (const [name, text] of Object.entries(TABLES)) {
  test(`each row of a long table is told by itself, with the names of its columns: ${name}`, async () => {
    const format = name.split(' ')[0] as Format;
    const passages = passagesOf((await read(text, format)).blocks, 100);
    const lead = format === 'csv' ? '' : 'Prices without tax:\n';
    assert.ok(passages.some((passage) => passage.text === `${lead}Plan: Plan 20; Monthly fee: 29 AED; Transfer fee: 59 AED`), JSON.stringify(passages.slice(0, 3)));
    assert.equal(passages.filter((passage) => passage.text.includes('Monthly fee')).length, 24);
  });
}

test('a short table stays together, a table that arranges a page is no table, and a row over all columns heads those below it', async () => {
  const short = passagesOf((await read('| Day | Until |\n|---|---|\n| Monday | 18:00 |\n| Friday | 12:00 |', 'markdown')).blocks, 10);
  assert.deepEqual(short.map(({ text }) => text), ['- Day: Monday; Until: 18:00\n- Day: Friday; Until: 12:00']);
  assert.equal(await textOf('<table><tr><td><h2>Left</h2><p>One.</p><td><p>Two.</p></table>', 'html'), 'Left\nOne.\nTwo.');
  assert.equal(await textOf('<table><tr><th>Card<th>Fee<tr><td colspan=2>Gold<tr><td>First<td>5<tr><td>Second<td>7</table>', 'html'), 'Gold\nGold – Card: First; Fee: 5\nGold – Card: Second; Fee: 7');
  assert.equal(await textOf('<table><tr><th>Card<th>Fee<tr><td hidden>SECRET<td>5</table>', 'html'), 'Fee: 5');
});

test('hidden parts are counted, in a page and in Markdown, so that an approver is told', async () => {
  for (const [text, format, parts] of [
    ['<p>seen</p><div data-a="x" style="opacity:.01">SECRET</div><i hidden>SECRET</i>', 'html', 2], ['seen <a title="SECRET', 'html', 1],
    ['seen\n\n<div hidden>\n\nSECRET\n\n</div>\n\nseen too', 'markdown', 1], ['seen <span style="color:transparent">SECRET</span> seen', 'markdown', 1], ['seen\n\n<style>\nSECRET\n</style>\n<script>\nSECRET</script>', 'markdown', 2], ['seen <!-- SECRET --> seen', 'markdown', 1],
  ] as const) {
    const { blocks, hiddenParts } = await read(text, format);
    assert.deepEqual([hiddenParts, JSON.stringify(blocks).includes('SECRET'), JSON.stringify(blocks).includes('seen')], [parts, false, true], text);
  }
  assert.equal(await textOf('seen\n\n<div hidden>\n\nSECRET\n\n</div>\n\nseen too', 'markdown'), 'seen\nseen too', 'what follows is there');
});

test('what an ordinary page does with styles hides nothing', async () => {
  for (const style of ['margin:0 auto', 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%)', 'font:italic 700 14px/1.4 Arial, sans-serif', 'font-size:90%', 'font-size:0.875rem', 'color:#333', 'color:rgb(20 20 20 / 90%)', 'color:white;background:#003366', 'color:inherit', 'opacity:.9', 'width:100%;max-width:640px', 'margin-left:-15px', 'letter-spacing:.02em', 'line-height:1.5', 'display:flex', 'text-indent:1em', 'transform:none', 'z-index:10', 'height:auto']) {
    const { blocks, hiddenParts } = await read(`<div style="${style}">seen</div>`, 'html');
    assert.deepEqual([blocks.map(({ text }) => text), hiddenParts], [['seen'], 0], style);
  }
  // A visitor opens these by a click: their text is part of the page.
  assert.equal(await textOf('<details><summary>How?</summary>So.</details>', 'html'), 'How?\nSo.');
  assert.equal(await textOf('<p>one <b>two</p><p>three</b> four</p><div><span>five</div>six', 'html'), 'one two\nthree four\nfive\nsix');
});

test('a page\'s own style sheets hide text as a browser would, and what cannot be read of them is told', async () => {
  const seen = '<p>seen</p>';
  for (const [sheet, element] of [
    ['.x{display:none}', '<div class="a x">'], ['aside{display:none}', '<aside>'], ['#q{position:absolute;left:-9999px}', '<div id=q>'], ['@media all{.y{visibility:hidden}}', '<p class=y>'], ['@supports (display:grid){@media screen and (min-width:1px){.y{opacity:0}}}', '<p class=y>'],
    ['b,.a.b , i{font-size:0}', '<div class="b c a">'], ['div.x{DISPLAY:None !important}', '<div class=X>'], ['/* } */.x/**/{/*;*/display/**/:none}', '<div class=x>'], ['.a{content:"/*"} .x{display:none} .b{content:"*/"}', '<div class=x>'], ['.a{background:url(a/*b.png)} .x{display:none}', '<div class=x>'],
    ['.x{color:red;display:none', '<div class=x>'], ['} .x{display:none}', '<div class=x>'], ['@font-face{font-family:a} .x{display:none}', '<div class=x>'], ['.x{color:#fff;background:#fff}', '<div class=x>'], ['*{color:transparent}#y{color:red}', '<div>'], ['.x{@media all{display:none}}', '<div class=x>'],
  ] as const) for (const page of [`<style>${sheet}</style>${sheet.startsWith('*') ? '' : seen}${element}SECRET</div>`, `${sheet.startsWith('*') ? '' : seen}${element}SECRET</p></div></aside><style>${sheet}</style>`]) {
    if (sheet.startsWith('*')) await assert.rejects(read(page, 'html'), reasonIs('no_text'));
    else assert.deepEqual(((found) => [JSON.stringify(found.blocks).includes('SECRET'), JSON.stringify(found.blocks).includes('seen'), found.hiddenParts])(await read(page, 'html')), [false, true, 1], page);
  }
  for (const head of [
    '<link rel="stylesheet" href="a.css">', '<link href=a.css rel="Preload StyleSheet">', '<style>@import "a.css";</style>', '<style>.a{color:red}@import url(a.css);</style>', '<style>.a .x{display:none}</style>', '<style>.a>p{display:none}</style>', '<style>p:not(.z,.q){display:none}</style>', '<style>[class^=se]{display:none}</style>', '<style>.x\\:y{display:none}</style>',
    '<style>.a{.x{display:none}}</style>', '<style>.x{display:var(--d)}</style>', '<style>.x{color:#fff}</style>', '<svg><style>.x{display:none}</style></svg>',
  ]) assert.equal((await read(`${head}${seen}`, 'html')).unreadStyles, 1, head);
  // Nothing of this hides text, and nobody is told that it might.
  for (const sheet of ['.x{display:flex}', '@media print{p{display:none}}', '[hidden]{display:none}', 'p::before{display:none}', 'p:after{display:none}', 'p::-webkit-scrollbar{display:none}', 'p:-ms-input-placeholder{color:#fff;opacity:0}', 'p{box-shadow:0 1px 2px #000}', 'p{color:#222;box-shadow:inset 0 1px 1px rgba(0,0,0,.075)}', '@keyframes a{from{opacity:0}}', ':root{--d:none}', 'p{color:#222;background:#fff}', '']) {
    const { blocks, hiddenParts, unreadStyles } = await read(`<style>${sheet}</style><p class=x>seen`, 'html');
    assert.deepEqual([blocks.length, hiddenParts, unreadStyles], [1, 0, 0], sheet);
  }
  assert.equal((await read('seen\n\n<style>p{display:none}</style>\n', 'markdown')).unreadStyles, 1);
});

test('what may hide text and cannot be judged is told: a very long attribute, the first line or letter, colours on a ground of another place', async () => {
  const count = async (page: string): Promise<number> => (await read(page, 'html')).unreadStyles;
  const dark = 'body{background:#000}';
  for (const page of [
    `<style>.x{display:none}</style><p class="${'a '.repeat(10_050)}x">maybe`, `<style>#x{display:none}</style><p id="${' '.repeat(10_050)}x">maybe`, `<link rel="${' '.repeat(10_050)}stylesheet" href=a.css>maybe`,
    ...['::first-line', ':first-line', '::first-letter', ':first-letter'].map((part) => `<style>p${part}{font-size:0}</style><p>maybe`),
    `<style>${dark}.x{color:#000}</style><p class=x>maybe`, `<style>${dark}</style><p style="color:#000">maybe`, `<style>${dark}</style><p>maybe`, '<body bgcolor=black><p style="color:#000">maybe', '<body bgcolor="000000"><font color="000000">maybe', '<body background="night.png"><font color=black>maybe',
    '<div style="background:#000;color:#fff"><p style="color:#000">maybe</div>', '<style>.a{background-color:var(--dark)}.x{color:#111}</style><p>maybe', '<style>.a{background:#000;color:#fff}.x{background:#fff}</style><p>maybe', '<style>.a{background-image:url(a.png)}</style><p>maybe', '<style>p{color:#000;box-shadow:inset 0 0 0 999px #000}</style><p>maybe',
    ...[':-webkit-any-link', ':-moz-any-link', 'a:-webkit-any-link'].map((link) => `<style>${link}{display:none}</style><p>seen <a href=x>maybe</a>`),
    '<style>/* .x{display:none}</style><p>maybe', '<style>.a{content:".x{display:none}</style><p>maybe', '<style>.a{cursor:url(.x{display:none}</style><p>maybe',
  ]) assert.equal(await count(page), 1, page.slice(0, 60) + page.slice(-60));
  for (const page of ['<style>body{background:#fff}.x{color:#222}</style><p>seen', '<style>.a{background:#003366;color:#fff}</style><p>seen', '<p style="color:#222">seen', '<style>a{background:none;color:#036}b{background:transparent}</style><p>seen', '<body bgcolor=ffffff><font color="222222">seen']) assert.equal(await count(page), 0, page);
  assert.equal((await read('seen\n\n<div style="background:#000">\n\n<b style="color:#000">maybe</b>\n\n</div>\n', 'markdown')).unreadStyles, 1);
  // The end of a sheet is where a browser sees it.
  assert.ok(!(await textOf('<style></stylex>{}.x{display:none}</style><p>seen</p><p class=x>SECRET', 'html')).includes('SECRET'));
});

test('letters of a style or a class that are written as entities nobody reads count as hiding', async () => {
  for (const element of ['<div style="display&colon;none">', '<div style="dis&#112;lay:none">', '<div style="color:red&semi;display&colon;none">', '<div class="hid&zz;den">']) assert.deepEqual(((found) => [JSON.stringify(found.blocks).includes('SECRET'), found.hiddenParts])(await read(`<p>seen</p>${element}SECRET</div>`, 'html')), [false, 1], element);
});

test('style sheets made to be slow are read in a time that grows with their length', async () => {
  const time = async (page: string): Promise<number> => {
    const start = performance.now();
    await read(`<p>seen</p>${page}`, 'html');
    return performance.now() - start;
  };
  const many = Array.from({ length: 20_000 }, (_, n) => `.x.y${n}{display:none}`).join('');
  for (const page of [`<style>${many}</style>${'<p class="x">a'.repeat(20_000)}`, `<style>${'.a{'.repeat(100_000)}</style>`, `<style>${'"'.repeat(200_001)}</style>`, `<style>${'/*'.repeat(100_000)}</style>`, `<style>${'url('.repeat(100_000)}</style>`, '<style>'.repeat(50_000), `<style>${'a,'.repeat(100_000)}{display:none}</style>`]) {
    const took = await time(page).catch((error: unknown) => (reasonIs('no_text')(error) ? 0 : Promise.reject(error)));
    assert.ok(took < 3000, `${page.slice(0, 30)}: ${took} ms`);
  }
});

const RULE = 'Every member may keep one boat at the pier for the whole of the season without any fee.';
test('a paragraph that points back stays with the rule before it, and a note under a table goes with every row', async () => {
  const filler = (n: number): string => `Words about something else that stand in paragraph ${n} and fill the passage up. `.repeat(3).trim();
  for (const exception of ['This does not apply to boats longer than twelve metres.', 'Except for boats longer than twelve metres.', 'These boats need a mark.', 'It ends in May.', 'However, larger boats pay.']) {
    for (let before = 0; before < 4; before += 1) {
      const text = [...Array.from({ length: before }, (_, n) => filler(n)), RULE, exception, filler(9)].join('\n\n');
      const holding = passagesOf((await read(text, 'markdown')).blocks, 50).filter((passage) => passage.text.includes(RULE));
      assert.equal(holding.length, 1);
      assert.ok(holding[0]?.text.includes(exception), `${before}: ${exception}`);
      assert.ok((holding[0]?.text.length ?? 0) <= MAX_PASSAGE);
    }
  }
  const arabic = ['يمكن لكل عضو ترك قارب واحد عند الرصيف طوال الموسم.', 'ولا ينطبق ذلك على القوارب الطويلة.', 'هذا للأعضاء فقط.', 'باستثناء القوارب الطويلة.'];
  for (const exception of arabic.slice(1)) assert.ok(passagesOf((await read(`${'كلمات عن شيء آخر تملأ المقطع حتى يمتلئ. '.repeat(11)}\n\n${arabic[0]}\n\n${exception}`, 'markdown')).blocks, 50).some(({ text }) => text.includes(arabic[0] as string) && text.includes(exception)), exception);

  // Within one long paragraph as well.
  for (let words = 40; words < 90; words += 1) {
    const long = `${'word '.repeat(words).trim()}. ${'text '.repeat(20).trim()}. ${RULE} This does not apply to long boats. ${'more '.repeat(40).trim()}.`;
    assert.ok(passagesOf((await read(long, 'markdown')).blocks, 50).some((passage) => passage.text.includes(`${RULE} This does not apply`)), String(words));
  }

  const note = 'All these fees are doubled during the regatta week.';
  for (const [format, text] of Object.entries({ markdown: `${TABLES.markdown}\n\n${note}`, html: `${TABLES.html}<p>${note}</p>` })) {
    const rows = passagesOf((await read(text, format as Format)).blocks, 100).filter((passage) => passage.text.includes('Monthly fee'));
    assert.equal(rows.length, 24);
    assert.ok(rows.every((passage) => passage.text.endsWith(note) && passage.text.length <= MAX_PASSAGE), format);
  }
  const items = passagesOf((await read(`${LISTS.markdown}\nThis list ends in May.`, 'markdown')).blocks, 100).filter((passage) => /^- /m.test(passage.text));
  assert.ok(items.length > 1 && items.every((passage) => passage.text.endsWith('This list ends in May.')));
});

test('a passage says when its document goes on', async () => {
  const more = async (text: string): Promise<boolean[]> => passagesOf((await read(text, 'markdown')).blocks, 100).map((passage) => passage.more === true);
  assert.deepEqual(await more('# A\n\nOne.\n\n# B\n\nTwo.'), [false, false]);
  assert.deepEqual(await more(`# A\n\n${'A sentence that goes on for a while. '.repeat(20)}`), [true, true]);
  assert.deepEqual(await more('# A\n\nOne.\n\n## Fees\n\nTwo.\n\n## Exceptions\n\nThree.'), [true, true, false]);
});

const told = async (html: string): Promise<{ readonly lines: string[]; readonly leads: (string | undefined)[]; readonly doubts: number; readonly hidden: number }> => {
  const { blocks, unreadStyles, hiddenParts } = await read(html, 'html');
  return { lines: blocks.map(({ text }) => text), leads: blocks.filter(({ line }) => line).map(({ line }) => line?.lead), doubts: unreadStyles, hidden: hiddenParts };
};

test('a table within an item or between two lists does not take from the items what they are items of', async () => {
  const nested = await told('<p>We do not cover the following:</p><ul><li>water damage<table><tr><th>Cause<th>Limit<tr><td>Pipe<td>5</table></li><li>war damage</li></ul>');
  assert.deepEqual([nested.lines.slice(1), nested.leads], [['water damage', 'Cause: Pipe; Limit: 5', 'war damage'], ['We do not cover the following:', 'We do not cover the following: water damage', 'We do not cover the following:']]);
  const spacer = await told('<p>We do not cover the following:</p><ul><li>water damage</li></ul><table><tr><td>spacer</td></tr></table><ul><li>war damage</li></ul>');
  assert.deepEqual([spacer.leads, spacer.doubts], [['We do not cover the following:', '', 'We do not cover the following:'], 1]);
  // A table of its own ends what the sentence holds for, and an approver is told.
  const table = await told('<p>We do not cover:</p><ul><li>water</li></ul><table><tr><th>Card<th>Fee<tr><td>Blue<td>25<tr><td>Green<td>40</table><ol><li>First you ask.</ol>');
  assert.deepEqual([table.leads, table.doubts], [['We do not cover:', '', '', ''], 1]);
});

test('a mark that stands above its line is never put to the figure before it', async () => {
  const { lines, doubts } = await told('<p>The fee is SAR 100<sup>1</sup> per card<sup>2</sup>.<p>Up to 10<sup>6</sup> riyals.<p>A room of 30 m<sup>2</sup> on the 5<sup>th</sup> floor.<p>Air without CO<sub>2</sub>.<p>From 20² or 5½ on.');
  assert.deepEqual(lines, ['The fee is SAR 100 ¹ per card ².', 'Up to 10 ⁶ riyals.', 'A room of 30 m² on the 5th floor.', 'Air without CO₂.', 'From 20 ² or 5 ½ on.']);
  assert.equal(doubts, 3);
  assert.deepEqual((await read('The fee is 100<sup>1</sup>.', 'markdown')).blocks.map(({ text }) => text), ['The fee is 100 ¹.']);
});

test('what is struck through does not hold any more: it is left out and counted', async () => {
  const { lines, hidden } = await told('<p>The price is <s>500</s> <del>600</del> <span style="text-decoration: line-through">700</span> 800 SAR.');
  assert.deepEqual([lines, hidden], [['The price is 800 SAR.'], 3]);
  const sheet = await told('<style>.old { text-decoration: line-through red } .was { text-decoration-line: line-through } a { text-decoration: none }</style><p>Now <b class="old">500</b> <b class="was">600</b> <a>800</a> SAR.');
  assert.deepEqual([sheet.lines, sheet.hidden], [['Now 800 SAR.'], 2]);
  const { blocks, hiddenParts, unreadStyles } = await read('The price is ~~500~~ 800 SAR.\n\nOr ~~600\n700~~ SAR.', 'markdown');
  assert.deepEqual([blocks.map(({ text }) => text), hiddenParts, unreadStyles], [['The price is 800 SAR.', 'Or 600 700 SAR.'], 1, 2]);
});

test('a sign before a figure in a plain text stays, because nobody can say whether it begins an item', async () => {
  assert.deepEqual((await read('Change in degrees:\n- 5\n- mild', 'text')).blocks.map(({ text }) => text), ['Change in degrees:', '- 5', 'mild']);
});

test('a row of a table names its columns only where the page shows that it does', async () => {
  const table = (rows: readonly (readonly string[])[]): string => `<table>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}`).join('')}`).join('')}</table>`;
  assert.deepEqual(await told(table([['Card', 'Fee 2025', 'Fee 2026'], ['Blue', '25', '30']])).then(({ lines, doubts }) => [lines, doubts]), [['Card; Fee 2025; Fee 2026', 'Blue; 25; 30'], 1]);
  assert.deepEqual(await told(table([['<b>Card</b>', '<b>Fee 2025</b>', '<b>Fee 2026</b>'], ['Blue', '25', '30']])).then(({ lines, doubts }) => [lines, doubts]), [['Card: Blue; Fee 2025: 25; Fee 2026: 30'], 0]);
  assert.deepEqual((await told(table([['Suite', '2000 SAR'], ['Double', '900 SAR']]))).lines, ['Suite; 2000 SAR', 'Double; 900 SAR']);
  assert.deepEqual((await told(table([['', '<b>Blue</b>', '<b>Green</b>'], ['Fee', '25', '30']]))).lines, ['Fee; Blue: 25; Green: 30']);
});

test('cells of a page that go over rows and columns are said of each, however far they say they go', async () => {
  const names = '<tr><th rowspan=2>Room<th colspan=2>Low season<th colspan=2>High season</tr><tr><th>Weekday<th>Weekend<th>Weekday<th>Weekend</tr>';
  const { lines, doubts } = await told(`<table>${names}<tr><td>Standard<td>350<td>420<td>500<td>600</tr><tr><td>Suite<td>900<td colspan=3>1,200</tr></table>`);
  assert.deepEqual([lines, doubts], [[
    'Room: Standard; Low season Weekday: 350; Low season Weekend: 420; High season Weekday: 500; High season Weekend: 600',
    'Room: Suite; Low season Weekday: 900; Low season Weekend: 1,200; High season Weekday: 1,200; High season Weekend: 1,200',
  ], 0]);
  assert.deepEqual((await told('<table><tr><th>Board<th>Meal<th>Price<tr><td rowspan=2>Half board<td>Breakfast<td>85<tr><td>Dinner<td>140<tr><td>Full board<td>All three<td>310</table>')).lines, ['Board: Half board; Meal: Breakfast; Price: 85', 'Board: Half board; Meal: Dinner; Price: 140', 'Board: Full board; Meal: All three; Price: 310']);
  const far = async (span: string): Promise<readonly string[]> => (await told(`<table><tr><th>Card<th>Fee<tr><td>Blue<td>25<tr><td ${span}>Green<tr><td>Red<td>70</table>`)).lines;
  for (const many of ['1000000', '99999999999999999999']) {
    assert.deepEqual(await far(`colspan=${many}`), ['Card: Blue; Fee: 25', 'Green', 'Green – Card: Red; Fee: 70']);
    // A cell that goes down for good moves what stands below it to the side: no figure there is told as a fee.
    assert.ok((await far(`rowspan=${many}`)).every((line) => !line.includes('Fee: 70')));
  }
  for (const none of ['0', '-3', 'x']) assert.equal((await far(`colspan=${none}`)).at(-1), 'Card: Red; Fee: 70', none);
});
