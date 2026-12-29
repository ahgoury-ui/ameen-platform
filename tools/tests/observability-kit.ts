/** The sources of the packages, for the tests that ask whether something is written anywhere. */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../lib/files.mjs';

export { repoRoot };
export const sourceFiles = (): string[] => readdirSync(join(repoRoot, 'packages')).flatMap((name) => readdirSync(join(repoRoot, 'packages', name, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts')).map((file) => join(repoRoot, 'packages', name, 'src', file)));
