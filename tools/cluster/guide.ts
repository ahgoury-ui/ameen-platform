/** The commands of the guide, run as they are written. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { ROOT } from '../tests/server-helpers.js';

const guide = readFileSync(join(ROOT, 'docs/guides/deploy.md'), 'utf8').replaceAll('\r\n', '\n');
const section = /\n## A cluster: Kubernetes and OpenShift\n([^]*?)\n## /.exec(guide)?.[1] ?? '';
const blocks = [...section.matchAll(/```\n([^]*?)```/g)].map(([, block = '']) => block);
const one = (word: string): string => {
  const found = blocks.filter((block) => block.includes(word));
  assert.equal(found.length, 1, `the guide has one block with ${word}`);
  return found[0] as string;
};

export const STEPS = Object.freeze({ secrets: one('create secret'), install: one('helm install'), upgrade: one('helm upgrade'), backup: one('create job') });

/** In a directory that has what the guide asks for. Does not hold up this process. */
export function follow(step: keyof typeof STEPS, folder: string, image: string): Promise<string> {
  const programs = [process.env['HELM'], process.env['KUBECTL']].flatMap((path) => (path === undefined ? [] : [dirname(path)]));
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-e', '-c', STEPS[step]], { cwd: folder, env: { ...process.env, AMEEN_IMAGE: image, PATH: [...programs, process.env['PATH']].join(delimiter) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (said += part.toString()));
    child.on('error', reject).on('close', (code) => (code === 0 ? resolve(said) : reject(new Error(`${step}, as the guide has it: ${said}`))));
  });
}
