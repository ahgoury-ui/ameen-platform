import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { TestContext } from 'node:test';

export const repoRoot = resolve(import.meta.dirname, '../..');

/** File contents by path relative to the tree root. */
export type Tree = Record<string, string>;

/** Writes a throwaway tree that is removed when the test ends. */
export function makeTree(t: TestContext, files: Tree): string {
  const root = mkdtempSync(join(tmpdir(), 'ameen-tools-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

export interface ToolResult {
  code: number | null;
  output: string;
}

/**
 * The environment without the words by which a workflow demands more of a tool than a developer's computer does
 * (REQUIRE_*) or leaves a stage to another job (*_TESTS). A test that starts a tool says itself what it demands:
 * what the run around it was told must not decide how the tool under test ends.
 */
export function withoutDemands(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^REQUIRE_|_REQUIRE_|_TESTS$/.test(name)));
}

/** Runs tools/<tool> as a process, exactly as `npm run` does. Asynchronous so tests can serve HTTP to it. */
export function runTool(tool: string, root: string, env: NodeJS.ProcessEnv = {}, args: readonly string[] = []): Promise<ToolResult> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [join(repoRoot, 'tools', tool), '--root', root, ...args], {
      env: { ...withoutDemands(process.env), AUDIT_REQUIRE_ONLINE: '', ...env },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      done({ code, output: output.replaceAll('\\', '/') });
    });
  });
}

/** A package manifest as the boundary check expects it. */
export function manifest(name: string, extra: object = {}): string {
  return JSON.stringify({ name: `@ameen/${name}`, version: '0.0.0', ...extra }, null, 2);
}
