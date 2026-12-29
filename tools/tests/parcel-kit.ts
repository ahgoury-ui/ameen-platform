/** Files that leave the platform: opened, changed and put together again by somebody who has no key, and given to the offline tool. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { readTar, tarEnd, tarFile, type TarFile } from '@ameen/trust';
import { ROOT } from './server-helpers.js';

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

export async function opened(bytes: Uint8Array): Promise<TarFile[]> {
  const files: TarFile[] = [];
  for await (const file of readTar(once(bytes))) files.push(file);
  return files;
}
export const packed = (files: readonly TarFile[]): Buffer => Buffer.concat([...files.flatMap((file) => [...tarFile(file)]), tarEnd()]);
export const textOf = (files: readonly TarFile[], path: string): string => {
  const file = files.find((one) => one.path === path);
  if (!file) throw new Error(`${path} is not there: ${files.map((one) => one.path).join(', ')}`);
  return new TextDecoder().decode(file.bytes);
};
export const jsonOf = (files: readonly TarFile[], path: string): any => JSON.parse(textOf(files, path));
/** The lines of every file of a directory, in their order. */
export const linesOf = (files: readonly TarFile[], directory: string): any[] => files.filter(({ path }) => path.startsWith(`${directory}/`)).flatMap(({ bytes }) => new TextDecoder().decode(bytes).split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)));

/** Runs tools/verify-ledger.mjs in a directory that holds nothing but the files it is given. */
export function offline(t: TestContext): (files: Readonly<Record<string, string | Uint8Array>>, ...args: string[]) => { readonly status: number | null; readonly output: string } {
  const directory = mkdtempSync(join(tmpdir(), 'ameen-offline-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (files, ...args) => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
    const run = ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(ROOT, 'tools/verify-ledger.mjs'), ...args];
    const { status, stdout, stderr } = spawnSync(process.execPath, run, { cwd: directory, encoding: 'utf8', env: { ...process.env, TSX_TSCONFIG_PATH: join(ROOT, 'tsconfig.base.json') } });
    return { status, output: (stdout + stderr).trim() };
  };
}
