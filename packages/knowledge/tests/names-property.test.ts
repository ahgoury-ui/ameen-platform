/**
 * A figure under a name that is not its own is the worst a reader of documents can do. So it is
 * not tested by examples alone: many documents are invented, with everything in them that has ever
 * put a name to a wrong figure, and of none of their figures may another name be told. On tables as
 * most files have them the names have to be there, or not to say them would be all it takes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { passagesOf } from '../src/chunk.js';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { NAMING } from '../src/extract/heads.js';
import { extract } from '../src/extract/index.js';
import { extractFile } from '../src/reading/read.js';
import { asExcel, asHtml, asLines, asPdf, asSlides, asWord } from './draw-tables.js';
import { Dice, Maker, compared, type Document, type Told, type Wishes } from './make-tables.js';

type Script = 'latin' | 'arabic';
const read = (bytes: Uint8Array<ArrayBuffer>, format: Parameters<typeof extractFile>[1]): Promise<Extracted> => extractFile(bytes, format, 300_000);
interface Format {
  readonly documents: number;
  /** No cell goes over several columns or rows. */
  readonly single?: boolean;
  /** Only the first table of a file can have names. */
  readonly alone?: boolean;
  /** The share of figures in plain tables that have to be told with the name of their column, and the share where only what the file marks gives names. */
  readonly named: number;
  readonly marked: number;
  readonly read: (document: Document, dice: Dice, script: Script, plain: boolean) => Promise<Extracted>;
}
const FORMATS: Readonly<Record<string, Format>> = {
  HTML: { documents: 400, named: 0.9, marked: 0.5, read: (document, dice) => extract(asHtml(document, dice), 'html', DEFAULT_KNOWLEDGE_LIMITS) },
  // Neither says that a cell goes over others.
  Markdown: { documents: 400, named: 0.9, marked: 0.9, single: true, read: (document) => extract(asLines(document, true), 'markdown', DEFAULT_KNOWLEDGE_LIMITS) },
  // Only its first row names the columns, and not where a name begins with a figure, as many of these do.
  CSV: { documents: 400, named: 0.5, marked: 0, single: true, alone: true, read: (document) => extract(asLines(document, false), 'csv', DEFAULT_KNOWLEDGE_LIMITS) },
  Word: { documents: 300, named: 0.9, marked: 0.4, read: (document, dice) => read(asWord(document, dice), 'docx') },
  Excel: { documents: 300, named: 0.8, marked: 0.25, read: (document, dice) => read(asExcel(document, dice), 'xlsx') },
  PowerPoint: { documents: 300, named: 0.9, marked: 0.9, read: (document, dice) => read(asSlides(document, dice), 'pptx') },
  // Names at one side of a column and figures at the other do not stand under each other for certain.
  PDF: { documents: 400, named: 0.6, marked: 0, read: (document, dice, script, plain) => read(asPdf(document, dice, script, plain), 'pdf') },
};

async function told(format: Format, seed: number, script: Script, wishes: Wishes): Promise<Told> {
  const dice = new Dice(seed);
  const document = new Maker(dice, { ...wishes, script }).document(wishes.plain && format.alone ? 1 : 1 + dice.below(4));
  const { blocks } = await format.read(document, dice, script, wishes.plain === true);
  return compared(document, blocks, passagesOf(blocks, 10_000));
}

test.afterEach(() => void (NAMING.byLooks = true));
for (const byLooks of [true, false]) for (const [name, format] of Object.entries(FORMATS)) for (const script of ['latin', 'arabic'] as const) {
  const how = `${name}, ${script}${byLooks ? '' : ', names only where they are marked'}`;
  const documents = byLooks ? format.documents : format.documents / 4;
  test(`no figure of an invented table is told under a name, a row or a heading of another, or in a place that is not its own: ${how}`, async () => {
    NAMING.byLooks = byLooks;
    let found = 0;
    for (let seed = 1; seed <= documents; seed += 1) {
      const { wrong, found: some } = await told(format, seed, script, { merged: format.single !== true, unmarked: format.single === true, drawn: name === 'PDF', sided: name === 'PDF' || name === 'Excel' });
      assert.deepEqual(wrong, [], `document ${seed}`);
      found += some;
    }
    assert.ok(found > 10 * documents, `${found} figures were found`);
  });

  test(`rows of another table right below one have none of its names: ${how}`, async () => {
    NAMING.byLooks = byLooks;
    // Two tables side by side go wrong in few of them only.
    for (let seed = 1; seed <= (name === 'Excel' ? documents : documents / 4); seed += 1) {
      const { wrong } = await told(format, seed, script, { stray: true, unmarked: format.single === true, drawn: name === 'PDF', sided: name === 'Excel' });
      assert.deepEqual(wrong, [], `document ${seed}`);
    }
  });

  test(`the names of columns are kept where they are plain to see: ${how}`, async (t) => {
    NAMING.byLooks = byLooks;
    let [plain, named] = [0, 0];
    for (let seed = 1; seed <= format.documents / 4; seed += 1) {
      const result = await told(format, seed, script, { plain: true });
      assert.deepEqual(result.wrong, [], `document ${seed}`);
      [plain, named] = [plain + result.plain, named + result.named];
    }
    t.diagnostic(`${named} of ${plain} figures have the name of their column (${Math.round((100 * named) / plain)} %)`);
    const least = byLooks ? format.named : format.marked;
    assert.ok(least === 0 ? named === 0 : named >= least * plain, `${named} of ${plain}`);
  });
}
