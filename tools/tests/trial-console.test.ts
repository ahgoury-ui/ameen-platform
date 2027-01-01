/** What the operator's console shows of trials is what the API answers, and no address is in either. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, type Row } from '../../apps/console/src/definition.js';
import { trialScreens } from '../../apps/console/src/screens/trials.js';
import { en } from '../../apps/console/src/texts/en.js';
import { PLATFORM } from './admin-helpers.js';
import { ADDRESS, DAY, trialWorld } from './trial-kit.js';

test('every value the screen of the trials names is there, its states have words, and nothing holds an address', async (t) => {
  const world = await trialWorld(t);
  const [open, ending] = [await world.trial(), await world.trial('visitor.two@visitors.example')];
  await world.later(DAY);
  await world.ok(PLATFORM, 'demo-owner', `/platform/trials/${ending}/end`, { body: { reason: 'somebody asked for it' } });
  const answer = (await world.ok(PLATFORM, 'demo-owner', '/platform/trials')) as Row;
  const [facts, list] = trialScreens[0]?.blocks ?? [];
  assert.ok(facts?.kind === 'facts' && list?.kind === 'list');
  for (const { path } of facts.facts) assert.notEqual(at(answer, path), undefined, path);
  const rows = new Map((answer['items'] as Row[]).map((row) => [row['id'], row]));
  for (const { path } of list.columns) assert.notEqual(at(rows.get(ending) as Row, path), undefined, path);
  for (const word of [at(answer, 'signUp.mail'), ...[...rows.values()].flatMap(({ state = null, why = null }) => [state, why])]) if (word !== null) assert.ok(Object.hasOwn(en, `v.${String(word)}`), String(word));
  const [end] = list.rowActions ?? [];
  assert.deepEqual([end?.when?.(rows.get(open) as Row), end?.when?.(rows.get(ending) as Row)], [true, false]);
  assert.ok(!JSON.stringify(answer).includes(ADDRESS.slice(0, 8)));
});
