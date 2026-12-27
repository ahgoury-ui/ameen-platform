/** Fetches the files pictures are read with. Each is of a fixed size and has a fixed digest: whatever else comes is thrown away. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isModelFile } from '@ameen/knowledge';

const TIMEOUT_MS = 600_000;

/** @typedef {import('@ameen/knowledge').ModelFile} ModelFile */

/**
 * @param {Response} response
 * @param {number} size
 */
async function bytesOf(response, size) {
  if (!response.ok || !response.body) throw new Error(`the address answered ${response.status}`);
  const parts = [];
  let held = 0;
  for await (const part of response.body) {
    held += part.length;
    if (held > size) throw new Error('more came than the file has');
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * @param {ModelFile} model
 * @param {string} file
 */
function isThere(model, file) {
  try {
    return isModelFile(model, readFileSync(file));
  } catch {
    return false;
  }
}

/**
 * Puts every file into `directory`, or throws and says which one is not right. A file that is right already is not fetched again.
 * @param {string} directory
 * @param {readonly ModelFile[]} models
 * @param {{ ask?: typeof fetch, say?: (text: string) => void }} [options]
 */
export async function fetchModels(directory, models, { ask = fetch, say = () => undefined } = {}) {
  mkdirSync(directory, { recursive: true });
  for (const model of models) {
    const file = join(directory, model.name);
    if (isThere(model, file)) {
      say(`${model.name}: there already`);
      continue;
    }
    const part = `${file}.part`;
    try {
      const bytes = await bytesOf(await ask(model.from, { signal: AbortSignal.timeout(TIMEOUT_MS) }), model.size);
      if (!isModelFile(model, bytes)) throw new Error('what came is not the file it should be: its size or its digest differs');
      writeFileSync(part, bytes);
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      throw new Error(`${model.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    say(`${model.name}: ${model.size} bytes, digest as it should be`);
  }
}
