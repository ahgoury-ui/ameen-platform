import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

/** Runs code in a process where the database drivers cannot be loaded, as if they were not installed. */
function withoutDrivers(code: string): { status: number | null; output: string } {
  const block = `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (/^(pg|node:sqlite)$/.test(specifier)) throw new Error('driver not installed: ' + specifier);
      return next(specifier, context);
    } });`;
  const entry = pathToFileURL(join(import.meta.dirname, '../src/index.ts')).href;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--import', `data:text/javascript,${encodeURIComponent(block)}`, '--input-type=module', '--eval',
      `import { MemoryStore, PostgresStore } from ${JSON.stringify(entry)}; import { tenantScope } from '@ameen/kernel'; const scope = tenantScope('t'); ${code}`],
    { encoding: 'utf8', cwd: join(import.meta.dirname, '..') },
  );
  return { status, output: stdout + stderr };
}

test('the memory store runs with no database driver installed', () => {
  const { status, output } = withoutDrivers("const s = new MemoryStore(); await s.storage.kv.set(scope, 'n', 'k', 1); console.log((await s.storage.kv.get(scope, 'n', 'k')).value);");
  assert.equal(status, 0, output);
  assert.equal(output.trim(), '1');
});

test('the PostgreSQL store without its driver is unavailable, and says why', () => {
  const { status, output } = withoutDrivers("const s = new PostgresStore({ url: 'postgres://x' }); await s.storage.kv.get(scope, 'n', 'k').catch((e) => console.log(e.code, e.message));");
  assert.equal(status, 0, output);
  assert.match(output, /^unavailable .*not installed/);
});
