/** The packs of this repository, checked and loaded as a deployment loads them, with the development key they are signed with. */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cryptoRegistry } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, createPackLoader } from '@ameen/packs';
import { repoRoot } from './files.mjs';

/** Needs the packs built, for their hooks. @returns {Promise<import('@ameen/packs').LoadedPack[]>} */
export async function repositoryPacks() {
  const built = join(repoRoot, 'dist/packs/hooks.js');
  const hooks = existsSync(built) ? (await import(pathToFileURL(built).href)).PACK_HOOKS : {};
  const loader = createPackLoader({ trust: { keys: DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), developmentKeys: 'accept' }, hooks });
  const ids = readdirSync(join(repoRoot, 'packs'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(repoRoot, 'packs', entry.name, 'pack.json'))).map(({ name }) => name).sort();
  return Promise.all(ids.map((id) => loader.load(join(repoRoot, 'packs', id))));
}
