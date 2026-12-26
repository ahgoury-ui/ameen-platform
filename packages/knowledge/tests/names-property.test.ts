/**
 * A figure under a name that is not its own is the worst a reader of documents can do. So it is
 * not tested by examples alone: many documents are invented, with everything in them that has ever
 * put a name to a wrong figure, and of none of their figures may another name be told. On tables as
 * most files have them the names have to be there, or not to say them would be all it takes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Extracted } from '../src/extract/blocks.js';
import { DEFAULT_KNOWLEDGE_LIMITS } from '../src/common.js';
import { extract } from '../src/extract/index.js';
import { extractFile } from '../src/reading/read.js';
import { asExcel, asHtml, asLines, asPdf, asSlides, asWord } from './draw-tables.js';
import { Dice, Maker, compared, type Document, type Told, type Wishes } from './make-tables.js';

type Script = 'latin' | 'arabic';
const read = (bytes: Uint8Array<ArrayBuffer>, format: Parameters<typeof extractFile>[1]): Promise<Extracted> => extractFile(bytes, format, 300_000);
interface Format {
  readonly documents: number;
  readonly most?: number;
  /** No cell goes over several columns or rows. */
  readonly single?: boolean;
  /** Only the first table of a file can have names. */
  readonly alone?: boolean;
  /** The share of figures in plain tables that have to be told with the name of their column. */
  readonly named: number;
  readonly read: (document: Document, dice: Dice, script: Script, plain: boolean) => Promise<Extracted>;
}
const FORMATS: Readonly<Record<string, Format>> = {
  HTML: { documents: 400, named: 0.9, read: (document, dice) => extract(asHtml(document, dice), 'html', DEFAULT_KNOWLEDGE_LIMITS) },
  // Neither says that a cell goes over others.
  Markdown: { documents: 400, named: 0.9, single: true, read: (document) => extract(asLines(document, true), 'markdown', DEFAULT_KNOWLEDGE_LIMITS) },
  // Only its first row names the columns, and not where a name begins with a figure, as many of these do.
  CSV: { documents: 400, named: 0.5, single: true, alone: true, read: (document) => extract(asLines(document, false), 'csv', DEFAULT_KNOWLEDGE_LIMITS) },
  Word: { documents: 300, named: 0.9, read: (document, dice) => read(asWord(document, dice), 'docx') },
  Excel: { documents: 300, named: 0.8, read: (document, dice) => read(asExcel(document, dice), 'xlsx') },
  PowerPoint: { documents: 300, named: 0.9, read: (document, dice) => read(asSlides(document, dice), 'pptx') },
  // Names at one side of a column and figures at the other do not stand under each other for certain.
  PDF: { documents: 400, named: 0.6, read: (document, dice, script, plain) => read(asPdf(document, dice, script, plain), 'pdf') },
};

async function told(format: Format, seed: number, script: Script, wishes: Wishes): Promise<Told> {
  const dice = new Dice(seed);
  const document = new Maker(dice, { ...wishes, script }).document(wishes.plain && format.alone ? 1 : 1 + dice.below(4), format.most);
  const { blocks } = await format.read(document, dice, script, wishes.plain === true);
  return compared(document, blocks);
}

for (const [name, format] of Object.entries(FORMATS)) for (const script of ['latin', 'arabic'] as const) {
  test(`no figure of an invented table is told under a name, a row or a heading of another: ${name}, ${script}`, async () => {
    let found = 0;
    for (let seed = 1; seed <= format.documents; seed += 1) {
      const { wrong, found: some } = await told(format, seed, script, { merged: format.single !== true, drawn: name === 'PDF' });
      assert.deepEqual(wrong, [], `document ${seed}`);
      found += some;
    }
    assert.ok(found > 10 * format.documents, `${found} figures were found`);
  });

  test(`the names of columns are kept where they are plain to see: ${name}, ${script}`, async (t) => {
    let [plain, named] = [0, 0];
    for (let seed = 1; seed <= format.documents / 4; seed += 1) {
      const result = await told(format, seed, script, { plain: true });
      assert.deepEqual(result.wrong, [], `document ${seed}`);
      [plain, named] = [plain + result.plain, named + result.named];
    }
    t.diagnostic(`${named} of ${plain} figures have the name of their column`);
    assert.ok(named >= format.named * plain, `${named} of ${plain}`);
  });
}
