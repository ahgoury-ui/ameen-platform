/**
 * Hands on what a build made: its digest, as the builder says it, and the SHA-256 of the archive.
 * Usage: node tools/release/built.mjs <metadata of the builder> <archive> <architecture>
 */
import { readFileSync } from 'node:fs';
import { ARCHITECTURES, DIGEST, hand, sha256, whenStarted, wrong } from './common.mjs';

await whenStarted(import.meta, () => {
  const [metadata = '', archive = '', architecture = ''] = process.argv.slice(2);
  if (!ARCHITECTURES.some((known) => known === architecture)) wrong(`no architecture: ${architecture}`);
  const digest = String(JSON.parse(readFileSync(metadata, 'utf8'))['containerimage.digest']);
  if (!DIGEST.test(digest)) wrong(`the builder names no digest: ${digest}`);
  hand(`digest-${architecture}`, digest);
  hand(`sha256-${architecture}`, sha256(archive));
});
