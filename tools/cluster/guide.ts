/** The commands of the guide, run as they are written. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pause } from '../tests/rolling-nodes.js';
import { ROOT } from '../tests/server-helpers.js';
import { stuck } from './kube.js';

const guide = readFileSync(join(ROOT, 'docs/guides/deploy.md'), 'utf8').replaceAll('\r\n', '\n');
const section = /\n## A cluster: Kubernetes and OpenShift\n([^]*?)\n## /.exec(guide)?.[1] ?? '';
const blocks = [...section.matchAll(/```\n([^]*?)```/g)].map(([, block = '']) => block);
const one = (word: string): string => {
  const found = blocks.filter((block) => block.includes(word));
  assert.equal(found.length, 1, `the guide has one block with ${word}`);
  return found[0] as string;
};

export const STEPS = Object.freeze({ secrets: one('create secret'), install: one('helm install'), upgrade: one('helm upgrade'), backup: one('create job') });

/** In a directory that has what the guide asks for. Does not hold up this process, and ends early when a pod is stuck: Helm would wait its ten minutes. */
export async function follow(step: keyof typeof STEPS, folder: string, image: string): Promise<string> {
  const programs = [process.env['HELM'], process.env['KUBECTL']].flatMap((path) => (path === undefined ? [] : [dirname(path)]));
  // A group of its own, so that the end of the shell is the end of Helm.
  const child = spawn('sh', ['-e', '-c', STEPS[step]], { cwd: folder, detached: true, env: { ...process.env, AMEEN_IMAGE: image, PATH: [...programs, process.env['PATH']].join(delimiter) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (said += part.toString()));
  const ended = new Promise<number | null>((resolve, reject) => void child.on('error', reject).on('close', resolve));
  let going = true;
  const watch = (async () => {
    while (going) {
      await pause(3000);
      const why = going && step !== 'secrets' ? await stuck().catch(() => undefined) : undefined;
      if (!going || why === undefined || child.pid === undefined) continue;
      said += `\nended early: ${why}`;
      process.kill(-child.pid, 'SIGTERM');
      return;
    }
  })();
  const code = await ended.finally(() => (going = false));
  await watch;
  if (code !== 0) throw new Error(`${step}, as the guide has it: ${said}`);
  return said;
}
