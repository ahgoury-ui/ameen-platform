/**
 * Writes the files of the operator into a directory that the containers of one task share, and makes room for the
 * socket of the reader: for a service that can mount no file and whose shared directories belong to root, such as
 * ECS (decision 0109). It runs first, ends, and is given no secret.
 * Usage: node tools/place-files.mjs
 *   PLACE_INTO      the directory
 *   PLACE_FILES     a JSON object: the name of each file, and its text
 *   READER_ROOM     a directory in which the reader, another user, may make its socket. Absent: none is made
 */
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { PLACE_INTO: into, PLACE_FILES: given = '', READER_ROOM: room } = process.env;
try {
  if (!into) throw new Error('PLACE_INTO must name a directory');
  /** @type {unknown} */
  const files = JSON.parse(given || 'null');
  if (typeof files !== 'object' || files === null || Array.isArray(files)) throw new Error('PLACE_FILES must be a JSON object of names and texts');
  for (const [name, text] of Object.entries(files)) {
    // A name, and no way out of the directory.
    if (!/^[a-z0-9][a-z0-9.-]{0,63}$/.test(name) || typeof text !== 'string') throw new Error(`PLACE_FILES: ${JSON.stringify(name)} is no name of a file with a text`);
    // One that is there from a run before may be written by nobody, but be replaced.
    rmSync(join(into, name), { force: true });
    writeFileSync(join(into, name), text, { mode: 0o444 });
  }
  // As Kubernetes makes its empty directories. Only the containers of this task see it.
  if (room) chmodSync(room, 0o777);
  console.log(`place-files: wrote ${Object.keys(files).sort().join(', ')}`);
} catch (error) {
  console.error(`place-files: ${error instanceof SyntaxError ? 'PLACE_FILES is not JSON' : error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
