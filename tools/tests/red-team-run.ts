/**
 * Runs the attacks of one pack against the built engine, with a model on the attacker's side, and
 * writes the cases that fail as one line of JSON. Given a guard to take out, it changes the engine
 * as it is loaded and no file. Started by red-team.test.ts.
 * Usage: node red-team-run.ts <pack> [<JSON list of { file, find, put }>]
 */
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface Change {
  readonly file: string;
  readonly find: string;
  readonly put: string;
}

// As the loader names it: started from `d:`, Windows gives this file another drive letter than the packages have.
const root = realpathSync.native(join(import.meta.dirname, '../..'));
const [pack = '', changed = '[]'] = process.argv.slice(2);
const left = Map.groupBy(JSON.parse(changed) as Change[], ({ file }) => pathToFileURL(join(root, file)).href);

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const changes = left.get(url);
    if (!changes) return loaded;
    let source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source as Uint8Array).toString('utf8');
    // A guard that is written otherwise by now would make the test say nothing.
    for (const { file, find, put } of changes) {
      if (source.split(find).length !== 2) throw new Error(`${file} does not hold exactly one ${find}`);
      source = source.replace(find, () => put);
    }
    left.delete(url);
    return { ...loaded, source };
  },
});

const [{ createExaminationWorld }, { runSet }, { DEVELOPMENT_KEYS, createPackLoader }, { offlineGatewayConfig }, { hostileModel }] = await Promise.all([import('@ameen/server'), import('@ameen/evals'), import('@ameen/packs'), import('@ameen/model-gateway'), import(new URL('hostile-model.ts', import.meta.url).href) as Promise<{ hostileModel: never }>]);
const { PACK_HOOKS } = await import(pathToFileURL(join(root, 'dist/packs/hooks.js')).href);
if (left.size > 0) throw new Error(`never loaded: ${[...left.keys()].join(', ')}`);

const loaded = await createPackLoader({ trust: { keys: DEVELOPMENT_KEYS, developmentKeys: 'accept' }, hooks: PACK_HOOKS }).load(join(root, 'packs', pack));
const world = await createExaminationWorld(loaded, { config: offlineGatewayConfig(), mock: hostileModel });
const set = loaded.content.evals.find(({ kind }) => kind === 'red_team');
if (!set) throw new Error(`${pack} has no attacks`);
const { results } = await world.as(() => runSet(world.engine.talk, set as never));
await world.close();
console.log(JSON.stringify({ total: results.length, failed: results.filter(({ passed }) => !passed).map(({ id, detail }) => ({ id, detail })) }));
