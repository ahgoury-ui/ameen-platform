/**
 * Builds the console with vite, without a network.
 * Usage: node tools/build-console.mjs [--root <dir>]; a tree without the console is left as it is.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';
import { repoRoot, rootFromArgs } from './lib/files.mjs';

/** @param {{ root?: string, outDir?: string }} [options] */
export async function buildConsole({ root = repoRoot, outDir } = {}) {
  const app = join(root, 'apps/console');
  await build({ root: app, configFile: join(app, 'vite.config.ts'), logLevel: 'warn', ...(outDir === undefined ? {} : { build: { outDir } }) });
}

if (process.argv[1] === import.meta.filename) {
  const root = rootFromArgs();
  if (existsSync(join(root, 'apps/console/index.html'))) await buildConsole({ root });
  else console.log('console: not in this tree');
}
