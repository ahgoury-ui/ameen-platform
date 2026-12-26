/** Files written to do harm, read by the real reader in its process: each is read or refused within the limit, and while that goes on other tenants' customers are answered. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { READER_ENTRY, READER_FILES, checkRead, type Format, type ReadLimits } from '@ameen/knowledge';
import { createProcessReader } from '../../packages/server/src/reader/index.js';
import { CASES, FULL } from '../../packages/knowledge/tests/cost-cases.js';
import * as office from '../../packages/knowledge/tests/make-office.js';
import { line, pdf } from '../../packages/knowledge/tests/make-pdf.js';
import { adminWorld } from './admin-helpers.js';

const LIMITS: ReadLimits = { maxDocumentCharacters: 2_000_000, maxSourceCharacters: 300_000, maxSourcePassages: 1000 };
const TIMEOUT = 30_000;
const program = { entry: READER_ENTRY, files: READER_FILES };

function reading(t: TestContext) {
  const lines: string[] = [];
  const reader = createProcessReader({ log: (...said) => void lines.push(JSON.stringify(said)), program, settings: { atOnce: 2, timeoutMs: TIMEOUT }, turns: { waitingPerTenant: 500, waiting: 500, waitMs: 3_600_000 } });
  t.after(() => reader.close());
  let tenant = 0;
  return { lines, async outcome(bytes: Uint8Array, format: Format): Promise<readonly [outcome: string, ms: number]> {
    const began = performance.now();
    const scope = tenantScope(['demo-shop', 'demo-bank'][(tenant += 1) % 2] as string);
    try {
      await checkRead(await reader.read(scope, { bytes, format, limits: LIMITS }), LIMITS);
      return ['read', performance.now() - began];
    } catch (error) {
      return [String((error as { details?: { reason?: string } }).details?.reason ?? error), performance.now() - began];
    }
  } };
}

test('every document that was written to be slow is read or refused within the limit, in the process that reads them', { timeout: 1_200_000 }, async (t) => {
  const { outcome } = reading(t);
  const jobs = Object.values(CASES).flatMap(([format, cases]) => cases.map(([name, build]) => ({ name: `${format} ${name}`, format, build })));
  const slowest: [string, number][] = [];
  // Two at a time, as the server does it.
  const work = async (): Promise<void> => {
    for (let job = jobs.pop(); job; job = jobs.pop()) {
      const [found, ms] = await outcome(new TextEncoder().encode(job.build(FULL)), job.format);
      assert.ok(!found.includes('reading_too_long') && !found.includes('Error'), `${job.name}: ${found}`);
      slowest.push([job.name, Math.round(ms)]);
    }
  };
  await Promise.all([work(), work()]);
  t.diagnostic(`the slowest: ${JSON.stringify(slowest.sort((a, b) => b[1] - a[1]).slice(0, 3))} of ${slowest.length}`);
});

const zeros = (mebi: number): Uint8Array => new Uint8Array(mebi * 1024 * 1024);
const W = `<w:document ${office.NS}><w:body>`;
const ooxml = (name: string, content: string | Uint8Array): readonly office.Part[] => [{ name, content }];
const word = (body: string): Uint8Array => office.docx('', ooxml('word/document.xml', `${W}${body}</w:body></w:document>`));
const sheet = (rows: string): Uint8Array => office.xlsx([{ name: 'A', xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>` }]);
const slide = (shapes: string): Uint8Array => office.pptx([{ shapes }]);
const many = (count: number, part: (index: number) => string): string => Array.from({ length: count }, (_, index) => part(index)).join('');
const stream = (content: string, says = ''): string => `<< ${says} /Length ${content.length} >>\nstream\n${content}\nendstream`;
/** Forms that each draw the next ten times. */
const doubling = Array.from({ length: 12 }, (_, index) => stream(index === 11 ? line(1, 1, 'x') : `/Fm Do `.repeat(10), `/Type /XObject /Subtype /Form /BBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> /XObject << /Fm ${11 + index} 0 R >> >>`)).slice(0, 12);

const HOSTILE: Readonly<Record<string, () => readonly [Uint8Array, Format]>> = {
  'docx: a part that unpacks to a gigabyte': () => [office.docx('', ooxml('word/document.xml', zeros(400))), 'docx'],
  'docx: many parts that unpack to much': () => [office.docx(office.para('x'), ['styles', 'numbering'].map((name) => ({ name: `word/${name}.xml`, content: zeros(60) }))), 'docx'],
  'docx: elements within each other': () => [word('<w:p>'.repeat(300_000)), 'docx'],
  'docx: a flood of short paragraphs': () => [word('<w:p><w:r><w:t>a</w:t></w:r></w:p>'.repeat(800_000)), 'docx'],
  'docx: one endless word': () => [word(office.para('a'.repeat(20_000_000))), 'docx'],
  'docx: tables in tables': () => [word(many(60, () => '<w:tbl><w:tr><w:tc>') + office.para('x') + many(60, () => '</w:tc></w:tr></w:tbl>')), 'docx'],
  'docx: a table of very many cells': () => [word(`<w:tbl>${many(20_000, () => `<w:tr>${office.cell('a').repeat(20)}</w:tr>`)}</w:tbl>`), 'docx'],
  'docx: a flood of styles': () => [office.docx(office.para('x'), ooxml('word/styles.xml', `<w:styles ${office.NS}>${many(300_000, (n) => `<w:style w:styleId="${n}"><w:basedOn w:val="${n - 1}"/></w:style>`)}</w:styles>`)), 'docx'],
  'docx: attributes without end': () => [word(`<w:p ${many(400_000, (n) => `a${n}="1" `)}/>`), 'docx'],
  'xlsx: a million texts': () => [office.xlsx([{ name: 'A', rows: [['x']] }], { shared: many(1_000_000, (n) => `<si><t>${n}</t></si>`) }), 'xlsx'],
  'xlsx: 16,384 columns': () => [sheet(many(20, (row) => `<row r="${row + 1}">${many(16_384, (column) => `<c r="${office.columnName(column)}${row + 1}"><v>1</v></c>`)}</row>`)), 'xlsx'],
  'xlsx: a million rows': () => [sheet(many(1_048_576, () => '<row><c><v>1</v></c></row>')), 'xlsx'],
  'xlsx: merged cells over everything': () => [office.xlsx([{ name: 'A', rows: Array.from({ length: 5000 }, (_, n) => [n]), behind: `<mergeCells>${many(19_000, () => '<mergeCell ref="B1:B1048576"/>')}</mergeCells>` }]), 'xlsx'],
  'xlsx: one text in every cell': () => [office.xlsx([{ name: 'A', xml: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${many(3000, () => `<row>${'<c t="s"><v>0</v></c>'.repeat(100)}</row>`)}</sheetData></worksheet>` }], { shared: `<si><t>${'a'.repeat(30_000)}</t></si>` }), 'xlsx'],
  'xlsx: a format of great length': () => [office.xlsx([{ name: 'A', rows: Array.from({ length: 5000 }, (_, n) => [office.formatted(n, 1)]) }], { formats: ['"a"\\b[c]_d'.repeat(20_000)] }), 'xlsx'],
  'pptx: very many shapes over each other': () => [slide(office.shape({ text: 'x', box: [1, 1, 1, 1] }).repeat(20_000)), 'pptx'],
  'pptx: groups within groups': () => [slide('<p:grpSp>'.repeat(190) + office.shape({ text: 'x' }) + '</p:grpSp>'.repeat(190)), 'pptx'],
  'pptx: very many slides': () => [office.pptx(Array.from({ length: 1500 }, () => ({ shapes: office.shape({ text: 'x' }) }))), 'pptx'],
  'pdf: forms that draw each other a billion times': () => [pdf(['/Fm Do'], { objects: doubling, resources: '/XObject << /Fm 10 0 R >>' }), 'pdf'],
  'pdf: a stream that unpacks to half a gigabyte': () => {
    const packed = Buffer.from(office.zip([{ name: 'a', content: zeros(500) }]));
    const body = packed.subarray(31, packed.readUInt32LE(18) + 31).toString('latin1');
    return [pdf(['/Fm Do'], { objects: [stream(`\u0078\u009c${body}\u0000\u0000\u0000\u0000`, '/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Filter /FlateDecode')], resources: '/XObject << /Fm 10 0 R >>' }), 'pdf'];
  },
  'pdf: a flood of drawing': () => [pdf(['0 0 600 800 re f '.repeat(200_000)]), 'pdf'],
  'pdf: a flood of letters in one place': () => [pdf([line(60, 700, 'a'.repeat(1000)).repeat(3500)]), 'pdf'],
  'pdf: letters of every size and angle': () => [pdf([many(30_000, (n) => `BT /F 9 Tf ${Math.cos(n)} ${Math.sin(n)} ${-Math.sin(n)} ${Math.cos(n)} ${n % 600} ${n % 800} Tm (ab) Tj ET `)]), 'pdf'],
  'pdf: a picture of a billion dots': () => [pdf([`${line(60, 700, 'x')} /Im Do`], { objects: [stream('abc', '/Type /XObject /Subtype /Image /Width 60000 /Height 60000 /ColorSpace /DeviceRGB /BitsPerComponent 8')], resources: '/XObject << /Im 10 0 R >>' }), 'pdf'],
  'pdf: states that are saved and never given back': () => [pdf(['q '.repeat(1_500_000) + line(60, 700, 'x')]), 'pdf'],
  'pdf: very many pages': () => [pdf(Array.from({ length: 4000 }, () => line(60, 700, 'x'))), 'pdf'],
};

test('files written to do harm are read or refused within the limit, each in its process, and nothing of them is said', { timeout: 1_200_000 }, async (t) => {
  const { outcome, lines } = reading(t);
  const found: Record<string, string> = {};
  for (const [what, make] of Object.entries(HOSTILE)) {
    const [bytes, format] = make();
    const [how, ms] = await outcome(bytes, format);
    found[what] = `${how} ${Math.round(ms)} ms, ${Math.round(bytes.length / 1024)} KiB`;
    assert.match(how, /^(?:read|too_large|too_deep|malformed|too_many_passages|reading_failed|reading_too_long|no_text)$/, what);
    assert.ok(ms < TIMEOUT + 5000, `${what}: ${ms}`);
  }
  t.diagnostic(JSON.stringify(found, null, 1));
  assert.doesNotMatch(lines.join(), /demo-shop|node_modules|\.js/);
});

test('while files written to do harm are read for one tenant, customers of another are answered as before', { timeout: 300_000 }, async (t) => {
  const [SHOP, HOTEL] = ['demo-shop', 'demo-hotel'] as const;
  const world = await adminWorld(t, { tenants: [SHOP, HOTEL], settings: { knowledge: { reading: { timeoutMs: 8000 } } } });
  // Several customers, because one may not ask without end.
  const customers = await Promise.all(['cust-1', 'cust-2', 'cust-3', 'cust-4', 'cust-5'].map(async (id) => ((token) => world.session(HOTEL, token).then((session) => ({ token, session })))(world.signIn.token(HOTEL, id, {}))));
  let asked = 0;
  const turn = async (): Promise<number> => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { token, session } = customers[(asked += 1) % customers.length] as (typeof customers)[number];
    const began = performance.now();
    assert.equal((await world.say(HOTEL, session, 'When does the pool open?', { token })).status, 200);
    return performance.now() - began;
  };
  const middle = (times: readonly number[]): number => [...times].sort((a, b) => a - b)[times.length >> 1] as number;
  await turn();
  const alone: number[] = [];
  for (let round = 0; round < 15; round += 1) alone.push(await turn());

  const wanted = ['pdf: forms that draw each other a billion times', 'docx: a flood of short paragraphs', 'xlsx: a million texts', 'pptx: very many shapes over each other'];
  const files = wanted.map((what) => ((HOSTILE[what] as () => readonly [Uint8Array, Format])()));
  let left = files.length;
  const answers: number[] = [];
  const attack = (async () => {
    for (const [bytes, format] of files) {
      const { status } = await world.ask(SHOP, 'demo-business', '/knowledge/sources', { body: { source: `bad-${left}`, title: 'Bad', name: `a.${format}`, data: Buffer.from(bytes).toString('base64') } });
      answers.push(status);
      left -= 1;
    }
  })();
  const meanwhile: number[] = [];
  let longest = 0;
  while (left > 0) {
    const ms = await turn();
    meanwhile.push(ms);
    longest = Math.max(longest, ms);
  }
  await attack;
  t.diagnostic(`a turn alone ${middle(alone).toFixed(1)} ms; while they were read ${middle(meanwhile).toFixed(1)} ms, the longest ${longest.toFixed(0)} ms, ${meanwhile.length} turns; answers ${answers.join()}`);
  assert.ok(meanwhile.length >= 20, `${meanwhile.length}`);
  assert.ok(middle(meanwhile) < 10 * middle(alone) + 100 && longest < 3000, `${middle(alone)} ${middle(meanwhile)} ${longest}`);
  // Another tenant's file is read as well, beside them.
  assert.ok(answers.every((status) => status < 500));
});

test('a server that stops while a file is read ends its reader and does not wait for it', { timeout: 60_000 }, async (t) => {
  const world = await adminWorld(t, { tenants: ['demo-shop'] });
  const [bytes, format] = (HOSTILE['pdf: forms that draw each other a billion times'] as () => readonly [Uint8Array, Format])();
  const asked = world.ask('demo-shop', 'demo-business', '/knowledge/sources', { body: { source: 'bad', title: 'Bad', name: `a.${format}`, data: Buffer.from(bytes).toString('base64') } }).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const began = performance.now();
  await world.server.stop();
  assert.ok(performance.now() - began < 10_000, `${performance.now() - began}`);
  await asked;
});
