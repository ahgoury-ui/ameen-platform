/**
 * Fetches the files pictures are read with (decision 0085) from their publisher, and keeps only what has the size
 * and the SHA-256 that are fixed in the code. The one command of the platform that fetches them: no server does.
 * Usage: npm run models:fetch [-- --to <directory>]     (default: models/pictures)
 */
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PICTURE_MODELS } from '@ameen/knowledge';
import { fetchModels } from './lib/picture-models.mjs';

const { values } = parseArgs({ options: { to: { type: 'string', default: join(import.meta.dirname, '..', 'models', 'pictures') } } });
const directory = resolve(values.to);
try {
  await fetchModels(directory, Object.values(PICTURE_MODELS), { say: (text) => console.log(`models: ${text}`) });
  console.log(`models: all there. Name this directory in the settings: "knowledge": { "pictures": { "languages": ["en"], "models": ${JSON.stringify(directory)} } }`);
} catch (error) {
  console.error(`models: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
