/**
 * Writes the filter that closes the network to the reader of documents in a cluster (decision 0103),
 * for the architecture it runs on. Used by the build of the image.
 * Usage: node tools/make-socket-filter.mjs <file>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { socketFilter } from './lib/socket-filter.mjs';

const file = process.argv[2];
if (!file) throw new Error('name the file to write');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, socketFilter(process.arch));
