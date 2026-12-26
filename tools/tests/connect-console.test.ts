/** The wizard of the console against the API: what its steps send is taken, what comes back is what they show, and every code has a word. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { asJson, changed, connectionWith, contentOf, lookedOf, packsOf, stepToStart, waitsForYes, type Content, type Looked, type Reply, type Turn } from '../../apps/console/src/connect.js';
import type { Json, Row, WizardBlock } from '../../apps/console/src/definition.js';
import { connectScreens } from '../../apps/console/src/screens/connect.js';
import { en } from '../../apps/console/src/texts/en.js';
import { requestFor } from '../../apps/console/src/ui/connect/work.js';
import { journeys } from '../lib/connect-journey.mjs';
import { connectWorld } from './connect-world.js';
import { ROOT } from './server-helpers.js';

const BLOCK = connectScreens[0]?.blocks[0] as WizardBlock;

test('one goes through the steps as the console does, and a second finds the draft as it was left', async (t) => {
  const world = await connectWorld(t);
  const as = (who: string) => async (id: string, row: Row, values: Row): Promise<Json> => {
    const { action, path, input } = requestFor(BLOCK, id, row, values);
    return world.person(who)(path, action.method === 'GET' ? undefined : (input as never), action.method) as Promise<Json>;
  };
  const [admin, engineer] = [as('demo-admin'), as('demo-engineer')];
  const list = await world.person('demo-admin')('/connect/drafts');
  const [pack] = packsOf(list);
  assert.ok(pack && pack.locales.length > 0 && pack.notices.length > 0 && pack.agents.some(({ changes, subAgents }) => changes && subAgents.length > 0));
  let looked = lookedOf(await engineer('begin', {}, { title: 'Points', pack: pack.id }));
  assert.equal(stepToStart(looked), 'assistant');
  const save = async (content: Content, by = engineer): Promise<Looked> => (looked = lookedOf(await by('save', { id: looked.draft.id, version: looked.version }, { content: asJson(content) })));
  const ask = (id: string, values: Row, by = engineer): Promise<Json> => by(id, { id: looked.draft.id, version: looked.version }, values);

  // Half filled in is kept as well: nobody loses what they typed.
  await save({ ...contentOf(looked.draft), brand: { name: 'Mira' }, connection: connectionWith(null, { kind: 'mcp', displayName: 'Points', id: 'points', location: 'not an address yet' }) });
  assert.equal(stepToStart(looked), 'connection');
  const journey = journeys(world.systems).tools;
  await save({ ...contentOf(looked.draft), connection: connectionWith(looked.draft.connection, { location: String(journey.connection['location']) }) });
  looked = lookedOf(await ask('source', { tools: true }));
  const before = looked.draft;
  assert.deepEqual((await save(contentOf(looked.draft))).draft.choices, before.choices, 'kept without a change is no change');

  const choices = structuredClone(looked.draft.choices);
  journey.settle(choices);
  let content: Content = { ...contentOf(looked.draft), choices };
  for (const name of [journey.read, journey.write]) content = changed(changed(content, name, { use: true }), name, { reviewed: true });
  // Another person takes over in the middle.
  looked = lookedOf(await admin('open', { id: looked.draft.id }, {}));
  await save(content, admin);
  assert.deepEqual([looked.problems, stepToStart(looked)], [[], 'trial']);
  const seen = await ask('preview', { operation: journey.read, arguments: {}, real: false }, admin) as Row;
  assert.deepEqual([seen['from'], seen['found']], ['sample', {}]);
  const turns: Turn[] = journey.say.map((text) => ({ text }));
  const talk = async (): Promise<readonly Reply[]> => ((await ask('sandbox', { talk: asJson({ turns }), locale: 'en', anonymous: false }, admin)) as Row)['replies'] as unknown as readonly Reply[];
  const asked = await talk();
  assert.deepEqual([waitsForYes(asked), asked.at(-1)?.ran], [true, []]);
  turns.push({ confirm: true });
  assert.equal((await talk()).at(-1)?.ran[0]?.system, 'points/donate_points');
  assert.equal(((await ask('submit', { reason: 'connect it' }, admin)) as any).change.status, 'pending');
  assert.equal(((await ask('connection', { reason: 'to try it' }, admin)) as any).change.status, 'pending');
  await ask('remove', {}, admin);
  assert.deepEqual(world.changes(), []);
});

test('every code the wizard can be given has a word, and no word is about nothing', () => {
  const read = (directory: string): string => readdirSync(join(ROOT, directory), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')).map((name) => readFileSync(join(ROOT, directory, name), 'utf8')).join('\n');
  const [wizard, gateway] = [read('packages/control-plane/src/connect'), read('packages/action-gateway/src')];
  // Where a person decided otherwise is said in the summary alone, in words of its own.
  const codesIn = (source: string): readonly string[] => [...source.matchAll(/(?:\btell\((?:[^()']*\? )?|\bcode: |\btried\(|\? )'([a-z]+(?:_[a-z]+)+)'(?: : '([a-z]+(?:_[a-z]+)+)')?/g)].flatMap(([, one, other]) => [one, other]).filter((code): code is string => code !== undefined && !['leave_out', 'address_not_reachable'].includes(code));
  const summary = readFileSync(join(ROOT, 'packages/control-plane/src/connect/summary.ts'), 'utf8');
  // Where rules start from is a state and no problem.
  const startingRules = readFileSync(join(ROOT, 'packages/control-plane/src/connect/starting-rules.ts'), 'utf8');
  assert.ok(['rules_in_force', 'packs', 'nothing'].every((from) => startingRules.includes(`'${from}'`) && Object.hasOwn(en, `v.${from}`)));
  const [told, departed] = [codesIn(wizard.replace(summary, '').replace(startingRules, '')), codesIn(summary)];
  assert.ok(departed.length > 9, String(departed.length));
  assert.deepEqual([...new Set(departed)].filter((code) => !Object.hasOwn(en, `d.${code}`)), []);
  assert.ok(told.length > 35, String(told.length));
  assert.deepEqual([...new Set(told)].filter((code) => !Object.hasOwn(en, `p.${code}`)), []);
  const reasons = [...read('packages/action-gateway/src/import').matchAll(/(?:return|reason:|\?|:) '([a-z]+(?:_[a-z]+)+)'/g)].map(([, code]) => code as string);
  assert.deepEqual([...new Set(reasons)].filter((code) => !['n', 'k', 'r'].some((group) => Object.hasOwn(en, `${group}.${code}`))), []);
  const unused = Object.keys(en).filter((key) => /^[pnkrd]\./.test(key)).filter((key) => !`${wizard}${gateway}`.includes(`'${key.slice(2)}'`));
  assert.deepEqual(unused, []);
});
