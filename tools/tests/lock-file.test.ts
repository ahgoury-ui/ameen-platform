/** `npm ci` installs what the lock file has and says nothing about an optional package that is missing from it. npm itself drops one now and then when another is added. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
type Names = Readonly<Record<string, string>>;
interface Manifest {
  readonly version?: string;
  readonly dependencies?: Names;
  readonly devDependencies?: Names;
  readonly optionalDependencies?: Names;
}

test('every package this repository asks for is in the lock file, in the version it asks for', () => {
  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { readonly packages: Readonly<Record<string, Manifest>> };
  const own = Object.keys(packages).filter((path) => !path.includes('node_modules/'));
  assert.ok(own.length > 14);
  const missing: string[] = [];
  let seen = 0;
  for (const path of own) {
    const { dependencies, devDependencies, optionalDependencies } = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as Manifest;
    for (const [name, wanted] of Object.entries({ ...dependencies, ...devDependencies, ...optionalDependencies })) {
      if (name.startsWith('@ameen/')) continue;
      seen += 1;
      const locked = packages[join(path, 'node_modules', name).replaceAll('\\', '/')] ?? packages[`node_modules/${name}`];
      if (locked?.version !== wanted) missing.push(`${path || '.'} asks for ${name} ${wanted}, the lock file has ${locked?.version ?? 'none'}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(seen > 5);
});
