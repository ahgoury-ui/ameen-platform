/** What a second person sees and what needs one: text that a bundle brings, an address that changed, and a ceiling that lets no document go to a model. On a running server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import { adminWorld } from './admin-helpers.js';

const SHOP = 'demo-shop';

test('whoever approves a bundle reads all knowledge text it brings and all it takes away, and what stays is not shown as new', async (t) => {
  const world = await adminWorld(t, { tenants: [SHOP] });
  const ok = (who: string, path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, who, path, body ? { body } : {});
  const file = async (source: string, content: string): Promise<void> => {
    await ok('demo-business', '/knowledge/sources', { source, title: source, name: `${source}.md`, content, ...((await ok('demo-auditor', '/knowledge/sources')).items.some(({ id }: any) => id === source) ? { replace: true } : {}) });
    await world.twoPeople(SHOP, 'demo-business', 'demo-risk', `/knowledge/sources/${source}/changes`, {});
  };
  const parts = Array.from({ length: 12 }, (_, n) => `# Part ${n}\n\nThe text of part ${n} is long enough to be read.`);
  await file('terms', parts.join('\n\n'));
  await file('gone-later', 'This one is only in the bundle.');
  const kept = await ok('demo-admin', '/bundle/export', {});
  const { digest } = await ok('demo-admin', '/bundle', { bundle: kept.bundle });
  // What is in force afterwards: one paragraph more at the beginning, one changed, one source more and one less.
  await file('terms', ['# Before all\n\nA new paragraph.', ...parts.with(5, '# Part 5\n\nAnother text of part 5.')].join('\n\n'));
  await file('about', 'This one came later.');
  await ok('demo-business', '/knowledge/sources/gone-later/withdraw', { reason: 'no longer so' });

  const { change } = await ok('demo-admin', '/bundle/changes', { digest, reason: 'back to what it was' });
  const seen = (await ok('demo-risk', `/changes/${change.id}`)).content.parts.find(({ part }: any) => part === 'knowledge');
  assert.deepEqual(seen.wanted.sources.terms.text, ['Part 5: The text of part 5 is long enough to be read.'], 'only what differs is shown as differing, whatever was put before it');
  assert.equal(seen.wanted.sources.terms.unchanged.length, 11, 'and the rest is there to be read as well');
  assert.deepEqual(seen.current.sources.terms.text, ['Before all: A new paragraph.', 'Part 5: Another text of part 5.']);
  assert.deepEqual([Object.keys(seen.wanted.sources), Object.keys(seen.current.sources)], [['gone-later', 'terms'], ['about', 'terms']]);
  assert.deepEqual(seen.wanted.sources['gone-later'].text, ['This one is only in the bundle.']);
  assert.deepEqual(seen.current.sources.about.text, ['This one came later.']);
  assert.deepEqual(seen.wanted.sources.terms.terms.labels, [], 'who may see it');
  // Every passage of the bundle is in one of the lists.
  const own = (JSON.parse(JSON.stringify(kept.bundle)) as any).content.knowledge.sources.flatMap(({ passages }: any) => passages.map(({ text }: any) => text));
  const shown = JSON.stringify(seen.wanted);
  for (const text of own) assert.ok(shown.includes(JSON.stringify(text).slice(1, -1)), text);
});

test('a ceiling of L0 in the tenant\'s own adjustments stops documents and questions from going to a model, as it stops a turn', async (t) => {
  const world = await adminWorld(t, { tenants: [SHOP] });
  const ok = (who: string, path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, who, path, body ? { body } : {});
  const calls = async (): Promise<number> => (await ok('demo-auditor', '/usage')).items.length;
  const file = async (source: string): Promise<void> => {
    await ok('demo-business', '/knowledge/sources', { source, title: source, name: `${source}.md`, content: 'The roof garden is free on weekends.' });
    await world.twoPeople(SHOP, 'demo-business', 'demo-risk', `/knowledge/sources/${source}/changes`, {});
  };
  await file('first');
  for (let tries = 0; tries < 100 && (await calls()) === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok((await calls()) > 0, 'without it the text goes to a model');
  const pack = world.server.modules.packs.find(({ id }) => id === 'generic');
  await world.twoPeople(SHOP, 'demo-business', 'demo-risk', '/overlays/changes', { overlay: { format: 1, pack: 'generic', packVersion: pack?.version as string, ceiling: 'L0' } });
  const before = await calls();
  await file('second');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal((await ok('demo-auditor', '/knowledge/search', { text: 'Is the roof garden free?' })).items[0].enough, true, 'words still find it');
  await world.server.caretaker.round();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await calls(), before);
});
