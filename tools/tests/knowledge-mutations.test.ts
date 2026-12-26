/** Every passage of every document the demo tenants have, in both languages: it is told whole, with its title and headings, and there is no part a model or anything else could leave out. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { quoteOf } from '@ameen/agent-runtime';
import { MemoryStore } from '@ameen/store';
import { kit, T } from '../../packages/server/tests/knowledge-kit.js';
import { CLINIC } from '../lib/demo-knowledge.mjs';

const documentsOf = async (pack: string): Promise<typeof CLINIC> => (await readFile(new URL(`../../packs/${pack}/evals/knowledge.documents.jsonl`, import.meta.url), 'utf8')).split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as (typeof CLINIC)[number]);

test('a passage is told whole, under its title and headings, as what its document says', async () => {
  const documents = [...(await Promise.all(['bank', 'generic', 'hospitality'].map(documentsOf))).flat(), ...CLINIC];
  const [locales, scope] = [new Set<string>(), T('demo-shop')];
  const k = kit({}, { storage: new MemoryStore().storage });
  let passages = 0;
  for (const { id, title, locale, text } of documents) {
    locales.add(locale);
    const { id: version } = await k.knowledge.library.lay(scope, id, { text, format: 'markdown', terms: { title, locale, labels: [], expiresAt: null, origin: { kind: 'file', name: 'a.md' } }, by: { kind: 'staff', id: 'x' } });
    const content = (await k.knowledge.library.parts.shelf.read(scope, id, version))?.passages ?? [];
    for (const passage of content) {
      passages += 1;
      const lines = quoteOf({ ...passage, title }, locale).split('\n');
      assert.ok(lines[0]?.includes(title) && lines[0].endsWith(':'), 'the document is named first');
      assert.equal(lines.at(-1), locale === 'ar' ? 'إذا لم يُجب هذا عن سؤالك، فيمكن لأحد الموظفين مساعدتك.' : 'If this does not answer your question, a member of staff can help you.');
      const between = lines.slice(1, -1).join('\n');
      const goesOn = locale === 'ar' ? '\nيوجد في المستند المزيد عن هذا.' : '\nThe document says more on this.';
      const headings = passage.heading.split(' › ').filter((part, index) => part !== '' && !(index === 0 && part.toLowerCase() === title.toLowerCase()));
      assert.equal(between, `${headings.length === 0 ? '' : `${headings.join(' › ')}:\n`}${passage.text}${passage.more ? goesOn : ''}`);
    }
    // Where a passage does not say that there is more, no other one stands under its headings.
    for (const { heading, more } of content) if (!more) assert.equal(content.filter((other) => other.heading === heading).length, 1);
  }
  assert.deepEqual([...locales].sort(), ['ar', 'en']);
  assert.ok(passages > 30, `${passages} passages are too few to say anything`);
});
