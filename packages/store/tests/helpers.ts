import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { platformScope } from '@ameen/kernel';
import { SqliteStore, storeConformance, type ConformanceTarget } from '../src/index.js';

/** Runs the conformance suite as node tests, one at a time. */
export function registerConformance(name: string, target: ConformanceTarget): void {
  void describe(`store conformance: ${name}`, () => {
    for (const { group, name: title, run } of storeConformance(target)) test(`${group}: ${title}`, { timeout: 60_000 }, run);
  });
}

export function temporaryDirectory(): { path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), 'ameen-store-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 5 }) };
}

/** A new file per case. */
export function sqliteTarget(directory: string): ConformanceTarget {
  let count = 0;
  let path = '';
  const template = join(directory, 'template.db');
  return {
    persistent: true,
    async reset() {
      path = join(directory, `${(count += 1)}.db`);
      if (!existsSync(template)) {
        const store = new SqliteStore({ path: template, durable: false });
        await store.platform.migrate(platformScope());
        await store.platform.close(platformScope());
      }
      copyFileSync(template, path);
    },
    open: async (options) => new SqliteStore({ ...options, path, pollMs: 10, durable: false }),
  };
}
