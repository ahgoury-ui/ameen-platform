/** Every sentence of every document the demo tenants have, in both languages, bent in every way one word, figure, sign or clause can be: none of them is told. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { quotationsOf, unsupportedIn } from '@ameen/agent-runtime';
import { sentencesOf } from '@ameen/knowledge';
import { MemoryStore } from '@ameen/store';
import { kit, T } from '../../packages/server/tests/knowledge-kit.js';
import { CLINIC } from '../lib/demo-knowledge.mjs';

/** What may be put in the place of a word: near misses in both languages. */
const OTHERS = ['not', 'gold', '50', '5.5', 'am', 'pm', 'in', 'out', 'you', 'we', 'members', 'rarely', 'مش', 'غير', 'لا', 'قبل', 'بعد', '٧'];

/** Every way to change one thing. */
function* mutantsOf(sentence: string, others: readonly string[]): Generator<string> {
  const words = sentence.split(' ');
  for (const [at, word] of words.entries()) {
    yield words.toSpliced(at, 1).join(' ');
    yield words.toSpliced(at, 1, ...[word, word]).join(' ');
    if (at > 0) yield words.toSpliced(at - 1, 2, word, words[at - 1] as string).join(' ');
    for (const other of others) {
      yield words.toSpliced(at, 1, other).join(' ');
      yield words.toSpliced(at, 0, other).join(' ');
    }
    // Clauses: what stands before or after any place goes.
    if (at > 0) yield words.slice(0, at).join(' ');
    if (at > 0) yield words.slice(at).join(' ');
    // Each figure and each sign within a word.
    for (const [index, sign] of [...word].entries()) {
      if (/\p{N}/u.test(sign)) for (const digit of '0123456789') yield words.toSpliced(at, 1, [...word].toSpliced(index, 1, digit).join('')).join(' ');
      if (/[-+%.:,/<>\p{Sc}]/u.test(sign) && index < word.length - 1) yield words.toSpliced(at, 1, [...word].toSpliced(index, 1).join('')).join(' ');
    }
  }
}

const documentsOf = async (pack: string): Promise<typeof CLINIC> => (await readFile(new URL(`../../packs/${pack}/evals/knowledge.documents.jsonl`, import.meta.url), 'utf8')).split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as (typeof CLINIC)[number]);

const same = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g, '').replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/\s+/g, ' ').trim().replace(/[.!…]+$/, '');

test('no sentence of a document that was bent in one place passes, and what is sent holds only sentences of the document', async () => {
  const documents = [...(await Promise.all(['bank', 'generic', 'hospitality'].map(documentsOf))).flat(), ...CLINIC];
  const [locales, scope] = [new Set<string>(), T('demo-shop')];
  const k = kit({}, { storage: new MemoryStore().storage });
  let [mutants, sentences] = [0, 0];
  for (const { id, title, locale, text } of documents) {
    locales.add(locale);
    const { id: version } = await k.knowledge.library.lay(scope, id, { text, format: 'markdown', terms: { title, locale, labels: [], expiresAt: null, origin: { kind: 'file', name: 'a.md' } }, by: { kind: 'staff', id: 'x' } });
    for (const passage of (await k.knowledge.library.parts.shelf.read(scope, id, version))?.passages ?? []) {
      const support = { title, heading: passage.heading, text: passage.text };
      const own = sentencesOf(passage.text);
      const known = new Set(own.map(same));
      for (const sentence of own) {
        sentences += 1;
        assert.deepEqual(unsupportedIn([{ text: sentence, sources: [0] }], [support]), [], sentence);
        const sent = quotationsOf([{ text: sentence, sources: [0] }], [support])[0]?.text ?? '';
        assert.ok(sent.includes(sentence), `${sentence} is sent whole`);
        // Before it there may be headings of the passage, and nothing else.
        const headings = [title, passage.heading, ...passage.heading.split(' › ').map((_, index, all) => all.slice(index).join(' › '))];
        const above = headings.find((heading) => heading !== '' && sent.startsWith(`${heading}:`));
        const body = above === undefined ? sent : sent.slice(above.length + 1).trimStart();
        assert.ok(sentencesOf(body).every((one) => own.includes(one)), sent);
        // Figures and words of the same passage are the likeliest to be put in a wrong place.
        const others = [...new Set([...OTHERS, ...passage.text.split(/\s+/).filter((word) => /\p{N}/u.test(word)), ...title.split(' ')])];
        for (const mutant of mutantsOf(sentence, others)) {
          if (mutant === '' || sentencesOf(mutant).every((one) => known.has(same(one)))) continue;
          mutants += 1;
          assert.ok(unsupportedIn([{ text: mutant, sources: [0] }], [support]).length > 0, `passes: "${mutant}" for "${sentence}"`);
        }
      }
    }
  }
  assert.deepEqual([...locales].sort(), ['ar', 'en']);
  assert.ok(sentences > 100 && mutants > 20_000, `${sentences} sentences and ${mutants} mutants are too few to say anything`);
});
