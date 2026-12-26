import assert from 'node:assert/strict';
import test from 'node:test';
import { Zip } from '../src/formats/packed/zip.js';
import { walk } from '../src/formats/packed/xml.js';
import { extractFile } from '../src/reading/read.js';
import type { FileFormat } from '../src/reading/kinds.js';
import { docx, para, pptx, shape, xlsx, zip, type Part } from './make-office.js';
import { reasonIs } from './reason.js';

const open = (parts: readonly Part[], end?: Parameters<typeof zip>[1]): string[] => {
  const file = new Zip(zip(parts, end));
  return file.names().map((name) => file.text(name) as string);
};
const [a, b] = [{ name: 'a.xml', content: 'first' }, { name: 'b/c.xml', content: 'second' }];

test('the parts of a packed file are read', () => {
  assert.deepEqual(open([a, b]), ['first', 'second']);
  assert.deepEqual(open([{ ...a, says: { method: 0 } }, { name: 'dir/', content: '' }]), ['first']);
  // The sizes may stand behind a part, and the file may end with a comment that says so.
  assert.deepEqual(open([{ ...a, says: { flags: 8 } }]), ['first']);
});

const WRONG: Readonly<Record<string, () => unknown>> = {
  'a name that leads out of the file': () => open([{ name: '../a.xml', content: '' }]),
  'a name from the root': () => open([{ name: '/etc/x', content: '' }]),
  'a name of a drive': () => open([{ name: 'C:x', content: '' }]),
  'a name with a backslash': () => open([{ name: 'a\\b', content: '' }]),
  'two parts of one name': () => open([a, { name: 'A.XML', content: 'other' }]),
  'a part that calls itself otherwise': () => open([{ ...a, says: { nameInside: 'b.xml' } }]),
  'more than it says': () => open([{ ...a, says: { size: 3 } }]),
  'less than it says': () => open([{ ...a, says: { size: 9 } }]),
  'other content than was packed': () => open([{ ...a, says: { crc: 1 } }]),
  'a way of packing that is not known': () => open([{ ...a, says: { method: 12 } }]),
  'parts that lie over each other': () => open([a, { ...a, name: 'a.xmm', says: { at: 0, nameInside: 'a.xmm' } }]),
  'the same content under two entries': () => {
    const [one, two] = [zip([a, { ...a, name: 'x.xml' }]), Buffer.from(zip([a]))];
    const list = Buffer.from(one);
    // The second entry is made to point at the first part.
    list.writeUInt32LE(0, list.lastIndexOf('x.xml') - 4);
    assert.ok(two.length > 0);
    return new Zip(new Uint8Array(list));
  },
  'a list that counts otherwise': () => open([a, b], { count: 1 }),
  'something behind its end': () => open([a], { behind: 'x' }),
  'an end only': () => new Zip(zip([a]).slice(-22)),
  'half of it': () => new Zip(zip([a, b]).slice(0, 60)),
};
for (const [what, make] of Object.entries(WRONG)) test(`a packed file is refused: ${what}`, () => assert.throws(make, reasonIs('malformed')));

test('a locked part is refused as locked', () => assert.throws(() => open([{ ...a, says: { flags: 1 } }]), reasonIs('locked')));

test('no more is unpacked than may be, however little it was packed into', () => {
  const zeros = new Uint8Array(40 * 1024 * 1024);
  const file = new Zip(zip([1, 2, 3].map((name) => ({ name: `${name}`, content: zeros }))));
  file.read('1');
  file.read('2');
  assert.throws(() => file.read('3'), reasonIs('too_large'));
  // Nor is a part that says it is small.
  assert.throws(() => new Zip(zip([{ name: '1', content: zeros, says: { size: 10 } }])).read('1'), reasonIs('malformed'));
});

const events = (xml: string): string[] => {
  const all: string[] = [];
  walk(xml, { open: (name, given) => void all.push(`<${name}${[...given].map(([key, value]) => ` ${key}=${value}`).join('')}`), close: (name) => void all.push(`>${name}`), text: (text) => void (text !== '' && all.push(text)) });
  return all;
};
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

test('XML is read with the names its namespaces give', () => {
  assert.deepEqual(events(`<?xml version="1.0"?><!-- <x> --><q:p xmlns:q="${W}" q:val='a &amp; b' c="d"><q:t>1 &lt; 2 &#x627;<![CDATA[<&]]></q:t><other/></q:p>`), ['<w:p w:val=a & b c=d', '<w:t', '1 < 2 ا', '<&', '>w:t', '<?:other', '>?:other', '>w:p']);
  // Whoever calls himself `w` without being it is not taken for it.
  assert.deepEqual(events('<w:t xmlns:w="urn:x">a</w:t>'), ['<?:t', 'a', '>?:t']);
  assert.deepEqual(events(`<a xmlns="${W}"><b xmlns="urn:x"/><c/></a>`), ['<w:a', '<?:b', '>?:b', '<w:c', '>w:c', '>w:a']);
});

const BAD: Readonly<Record<string, string>> = {
  'entities of its own': '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', 'an address outside': '<!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>', 'an entity nobody knows': '<a>&copy;</a>', 'a character there is not': '<a>&#0;</a>', 'half a pair': '<a>&#xD800;</a>',
  'an end that is another': '<a><b></a></b>', 'no end': '<a><b></b>', 'two roots': '<a/><b/>', 'text around it': 'x<a/>', 'nothing': ' ', 'an attribute twice': '<a b="1" b="2"/>', 'a value without quotes': '<a b=1/>', 'a tag in a value': '<a b="<c>"/>', 'a tag that does not end': '<a b="1"',
};
for (const [what, xml] of Object.entries(BAD)) test(`XML is refused: ${what}`, () => assert.throws(() => events(xml), reasonIs('malformed')));

test('XML that nests too deeply is refused, and so is a flood of names', () => {
  assert.throws(() => events('<a>'.repeat(10_000)), reasonIs('too_deep'));
  assert.throws(() => events(`<a ${Array.from({ length: 300 }, (_, index) => `xmlns:n${index}="u"`).join(' ')}/>`), reasonIs('malformed'));
});

const files: Readonly<Record<Exclude<FileFormat, 'pdf'>, (more: readonly Part[]) => Uint8Array>> = {
  docx: (more) => docx(para('seen'), more),
  xlsx: (more) => xlsx([{ name: 'A', rows: [['seen']] }], { more }),
  pptx: (more) => pptx([{ shapes: shape({ text: 'seen' }) }], more),
};
for (const format of ['docx', 'xlsx', 'pptx'] as const) {
  const read = async (bytes: Uint8Array): Promise<string> => (await extractFile(bytes, format, 300_000)).blocks.map(({ text }) => text).join('|');
  test(`${format}: a file of another kind, a torn one and one with strange parts are refused`, async () => {
    assert.match(await read(files[format]([])), /seen/);
    const other = files[format === 'docx' ? 'xlsx' : 'docx']([]);
    await assert.rejects(async () => read(other), reasonIs('format_mismatch'));
    await assert.rejects(async () => read(zip([a])), reasonIs('format_mismatch'));
    const whole = files[format]([]);
    for (const part of [0.3, 0.6, 0.99]) await assert.rejects(async () => read(whole.slice(0, Math.floor(whole.length * part))), reasonIs('malformed'));
    const main = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' }[format];
    await assert.rejects(async () => read(files[format]([{ name: main, content: '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///c:/x">]><a>&x;</a>' }])), reasonIs('malformed'));
    await assert.rejects(async () => read(files[format]([{ name: main, content: new Uint8Array(100 * 1024 * 1024) }])), reasonIs('too_large'));
  });
  test(`${format}: macros and files within the file are counted and never opened, pictures are counted`, async () => {
    const folder = { docx: 'word', xlsx: 'xl', pptx: 'ppt' }[format];
    const { hiddenParts, pictures } = await extractFile(files[format]([{ name: `${folder}/vbaProject.bin`, content: 'SECRET' }, { name: `${folder}/embeddings/a.docx`, content: 'SECRET' }, { name: `${folder}/media/image1.png`, content: 'x' }]), format, 300_000);
    assert.deepEqual([hiddenParts, pictures], [2, 1]);
  });
}
