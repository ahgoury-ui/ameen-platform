/** Where the platform keeps anything of somebody who signed up for a trial: what decision 0113 lists, and nothing that can be read in the files. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { tenantScope, type HoldingKind } from '@ameen/kernel';
import { send } from '../lib/http-client.mjs';
import { PLATFORM } from './admin-helpers.js';
import { ROOT } from './server-helpers.js';
import { ADDRESS, chatWord, comesIn, trialWorld } from './trial-kit.js';

const directory = mkdtempSync(join(tmpdir(), 'ameen-trial-files-'));
// After the server of the test has let go of them.
after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));

test('every group of things the store holds of a trial, and the platform of all trials, is on the list of decision 0113', async (t) => {
  const world = await trialWorld(t);
  const inside = await comesIn(world);
  const token = await chatWord(inside);
  const says = (path: string, body: object) => send(world.server.address, inside.host, path, { token, body });
  const { sessionId } = (await says('/v1/disclosure', { locale: 'en' })).json;
  const answer = await says('/v1/chat', { sessionId, idempotencyKey: 'first-message', input: { kind: 'text', text: 'hello' } });
  assert.equal(answer.status, 200, answer.text);
  const listed = [...readFileSync(join(ROOT, 'docs/decisions/0113-where-personal-data-is.md'), 'utf8').matchAll(/`([a-z_-]+(?:[.][a-z_-]+)*)(?:[.][*])?`/g)].map(([, name]) => String(name));
  const { holdings } = world.server.modules.store.storage;
  const held: string[] = [];
  for (const where of [PLATFORM, inside.id]) for (const kind of ['kv', 'documents', 'events', 'jobs', 'vectors'] satisfies HoldingKind[]) held.push(...(await holdings.list(tenantScope(where), kind, { limit: 1000 })).items);
  for (const name of ['control.trials', 'control.trials.state', 'control.trials.addresses', 'control.trials.links', 'control.trials.counts', 'server.trial.sign-in']) assert.ok(held.includes(name), name);
  assert.deepEqual(held.filter((name) => !listed.some((known) => name === known)).filter((name) => !listed.some((known) => known.includes('.') && !known.startsWith('control.trials') && name.startsWith(`${known}.`))), []);
});

test('whoever reads the files of the store finds no address in them, neither before the link is used nor after', async (t) => {
  const world = await trialWorld(t, { config: { store: { kind: 'sqlite', path: join(directory, 'store.db') } } });
  const found = (text: string): boolean => readdirSync(directory, { withFileTypes: true }).some((one) => one.isFile() && readFileSync(join(directory, one.name)).includes(text));
  await world.signsUp();
  assert.ok(found('control.trials.links'), 'these are the files');
  assert.equal(found(ADDRESS), false);
  const opened = await world.trials.open(await world.code(), 'browser-one');
  assert.equal(opened.is, 'open');
  assert.ok((await world.kept()).includes(ADDRESS));
  assert.equal(found(ADDRESS) || found(ADDRESS.split('@')[0] as string), false);
});
