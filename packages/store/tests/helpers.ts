import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { platformScope } from '@ameen/kernel';
import { SqliteStore, storeConformance, type ConformanceTarget } from '../src/index.js';

/** Runs the conformance suite as node tests, one at a time. */
export function registerConformance(name: string, target: ConformanceTarget): void {
  void describe(`store conformance: ${name}`, () => {
    for (const { group, name: title, run } of storeConformance(target)) test(`${group}: ${title}`, { timeout: 180_000 }, run);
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

/** Runs a file of this directory as another process and returns what it prints. Fails when it does not end by itself. */
export function runWorker(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const node = ['--conditions=ameen-source', '--no-warnings', '--import', import.meta.resolve('tsx'), join(import.meta.dirname, file), ...args];
    const child = spawn(process.execPath, node, { stdio: ['ignore', 'pipe', 'inherit'], timeout: 60_000 });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code, signal) => (code === 0 ? resolve(output.trim()) : reject(new Error(`${file} ended with ${code ?? signal} after printing "${output.trim()}"`))));
  });
}

/** The process ends although nobody stopped its subscription. */
export async function endsAfterClose(adapter: string, where = ''): Promise<void> {
  assert.equal(await runWorker('exit-worker.ts', [adapter, where]), 'closed');
}
