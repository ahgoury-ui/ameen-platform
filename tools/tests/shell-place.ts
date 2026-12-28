/** A directory in which a block of a guide runs as it is written, with stand-ins for the programs it calls. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { TestContext } from 'node:test';

/** On Windows the shell that comes with Git, which this repository needs anyhow. */
export const shell = process.platform === 'win32' ? join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../usr/bin/sh.exe') : 'sh';

export function place(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-steps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [work, bin] = [join(folder, 'work'), join(folder, 'bin')];
  for (const directory of [work, bin]) mkdirSync(directory);
  const program = (name: string, text: string): void => (writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`), chmodSync(join(bin, name), 0o755));
  const run = (step: string, env: Record<string, string> = {}) => {
    // The shell of Git puts its own programs first, so ours are put before them inside. From a file: Windows halves the backslashes of an argument.
    writeFileSync(join(folder, 'step'), `PATH="$(cd ../bin && pwd):$PATH"\n${step}`);
    const { status, stdout, stderr } = spawnSync(shell, ['../step'], { cwd: work, encoding: 'utf8', env: { ...process.env, PATH: [process.env['PATH'], join(shell, '..')].join(delimiter), serves: 'ameen-green', ...env } });
    return { status, said: `${stdout}${stderr}`, last: stdout.trim().split('\n').at(-1) };
  };
  return { work, program, run, files: () => readdirSync(work).sort(), write: (name: string, text: string) => writeFileSync(join(work, name), text) };
}
