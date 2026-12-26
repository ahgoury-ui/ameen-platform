/** What it costs to read an Office file or a PDF that was written to be slow: eight times as much of it may take about eight times as long, and not sixty-four times. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { extractFile } from '../src/reading/read.js';
import { cell, docx, item, para, pptx, run, shape, slideTable, table, xlsx } from './make-office.js';
import { line, pdf } from './make-pdf.js';

type Kind = Parameters<typeof extractFile>[1];
type Build = (size: number) => Uint8Array<ArrayBuffer>;

const many = (count: number, one: (index: number) => string): string => Array.from({ length: Math.round(count) }, (_, index) => one(index)).join('');
const rows = (count: number, columns: number, name: string, value: string): string[][] => Array.from({ length: Math.round(count) }, (_, row) => Array.from({ length: columns }, () => (row === 0 ? name : value)));
const raised = (index: number): string => run('2', index % 2 ? '<w:vertAlign w:val="superscript"/>' : '');

const CASES: Readonly<Record<string, readonly [Kind, number, Build]>> = {
  'Excel: names with figures over many rows': ['xlsx', 1600, (size) => xlsx([{ name: 'A', rows: rows(size, 150, 'Fee 2026 in all', '1') }])],
  'Excel: rows that all could be names': ['xlsx', 1600, (size) => xlsx([{ name: 'A', rows: rows(size, 150, 'Fee 2', 'Fee 3') }])],
  'Excel: many hidden columns and cells': ['xlsx', 1600, (size) => xlsx([{ name: 'A', rows: rows(size, 100, 'Fee', '1'), before: `<cols>${many(size, (at) => `<col min="${at + 1}" max="16384" hidden="1"/>`)}</cols>` }])],
  'Word: names with figures over many rows': ['docx', 800, (size) => docx(table(rows(size, 150, 'Fee 2026 in all', '1')))],
  'Word: many raised signs in one paragraph': ['docx', 80_000, (size) => docx(para(many(size, raised)))],
  'Word: many raised signs in a cell': ['docx', 80_000, (size) => docx(table([['Card', 'Fee'], [cell(para(many(size, raised))), '5']]))],
  'Word: many items at every depth': ['docx', 40_000, (size) => docx(many(size, (at) => item('a', at % 9)))],
  'PowerPoint: names with figures over many rows': ['pptx', 800, (size) => pptx([{ shapes: slideTable(rows(size, 150, 'Fee 2026 in all', '1')) }])],
  'PowerPoint: many boxes': ['pptx', 4800, (size) => pptx([{ shapes: many(size, (at) => shape({ text: 'a 1', box: [(at % 60) / 6, Math.floor(at / 60) / 12, 0.1, 0.05] })) }])],
  'PDF: many short words on one line': ['pdf', 24_000, (size) => pdf([many(size, (at) => line(10 + (at * 550) / size, 700, '1', 4))])],
  'PDF: many columns and rows': ['pdf', 24_000, (size) => pdf([many(size, (at) => line(10 + (at % 60) * 9, 780 - Math.floor(at / 60) * 1.8, at < 60 ? 'F' : '1', 4, at < 60))])],
  'PDF: lines that are not level': ['pdf', 24_000, (size) => pdf([many(size, (at) => line(10 + (at % 97) * 5, 780 - ((at * 7) % 7600) / 10, '1', 4 + (at % 5)))])],
  'PDF: small signs over one line': ['pdf', 24_000, (size) => pdf([many(size, (at) => line(10 + (at * 550) / size, at % 2 ? 706 : 700, '2', at % 2 ? 5 : 12))])],
  'PDF: many drawn lines beside a table': ['pdf', 16_000, (size) => pdf([many(size, (at) => `${10 + (at % 80) * 7} ${20 + Math.floor(at / 80) * 3.6} 6 0.4 re f\n`) + many(size / 20, (at) => line(10 + (at % 20) * 28, 780 - Math.floor(at / 20) * 15, 'a 1', 6))])],
};

async function timeOf(kind: Kind, bytes: Uint8Array): Promise<number> {
  assert.ok(bytes.length <= 4 * DEFAULT_KNOWLEDGE_LIMITS.maxFileBytes, `${bytes.length}`);
  const start = performance.now();
  // That a file is refused is an answer too.
  await extractFile(bytes, kind, 50_000_000).catch((error: { code?: string }) => assert.equal(error.code, 'validation_failed', String(error)));
  return performance.now() - start;
}

for (const [what, [kind, size, build]] of Object.entries(CASES)) {
  test(`reading a file takes time that grows with it and not with its square: ${what}`, async (t) => {
    const [few, all] = [build(size / 8), build(size)];
    await timeOf(kind, few);
    const small = await timeOf(kind, few);
    const most = 24 * small + 600;
    let full = await timeOf(kind, all);
    if (full > most) full = Math.min(full, await timeOf(kind, all));
    t.diagnostic(`${Math.round(small)} ms for an eighth, ${Math.round(full)} ms for ${all.length} bytes`);
    assert.ok(full <= most && full < 20_000, `${small} ms for an eighth, ${full} ms for all`);
  });
}
