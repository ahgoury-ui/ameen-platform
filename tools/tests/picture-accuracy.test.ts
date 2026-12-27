/**
 * What the readers of pictures really read, on pages we made ourselves with made-up fees. It needs
 * the files `npm run models:fetch` gets, which are not in this repository: name their directory in
 * PICTURE_MODELS. Without it this is skipped, and says so: then nothing here says how well pictures are read.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { tenantScope } from '@ameen/kernel';
import { checkScan } from '@ameen/knowledge';
import { createPictureReader } from '../../packages/server/src/reader/pictures.js';

const models = process.env['PICTURE_MODELS'] ?? '';
const skip = models === '' ? 'NOT MEASURED: PICTURE_MODELS does not name the directory that npm run models:fetch filled' : false;
const file = (name: string): Buffer => readFileSync(new URL(`pictures/${name}`, import.meta.url));
/** What stands on each page, by the program that drew it. */
const WRITTEN = JSON.parse(file('figures.json').toString('utf8')) as Record<string, string[]>;
/**
 * The least and the most that is taken of each page, in per cent, and how many figures may be wrong.
 * None may, but under the stamp: a digit it covers is lost, and what is left looks like a whole
 * figure to both readers. That was so when this was written, is a known limit of decision 0085, and
 * is why a person compares every figure. It may become less, and never more.
 */
const PAGES: readonly (readonly [name: string, least: number, most: number, wrong: number])[] = [['fees-en', 95, 100, 0], ['stamped-en', 80, 100, 3], ['fees-ar', 70, 100, 0], ['fees-arabic-digits', 0, 0, 0]];

test('figures of our own pages: in print, under a stamp, in Arabic text, and in digits of Arabic writing', { skip, timeout: 600_000 }, async (t) => {
  const reader = createPictureReader({ languages: ['en', 'ar'], models, settings: { timeoutMs: 180_000 }, log: () => undefined, ledger: { append: async () => assert.fail('the files are there and right') }, clock: { now: () => Date.now() } });
  t.after(() => reader.close());
  for (const [name, least, most, mayBeWrong] of PAGES) {
    const { lines } = checkScan(await reader.read(tenantScope('demo-shop'), file(`${name}.png`)));
    const written = [...(WRITTEN[name] ?? [])];
    const all = written.length;
    const taken = lines.flatMap(({ parts }) => parts.filter(({ kind }) => kind === 'figure').map(({ text }) => text));
    const wrong = taken.filter((text) => {
      const at = written.indexOf(text);
      if (at >= 0) written.splice(at, 1);
      return at < 0;
    });
    const share = Math.round((100 * (taken.length - wrong.length)) / all);
    t.diagnostic(`${name}: ${taken.length - wrong.length} of ${all} figures taken and right (${share} %), ${wrong.length} wrong${wrong.length > 0 ? `: ${wrong.join(' ')}` : ''}, not taken: ${written.join(' ')}`);
    assert.ok(wrong.length <= mayBeWrong, `${name}: wrong are ${wrong.join(' ')}`);
    assert.ok(share >= least && share <= most, `${name}: ${share} %`);
  }
});
