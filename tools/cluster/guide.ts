/** The commands of the guide, run as they are written. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pause } from '../tests/rolling-nodes.js';
import { ROOT } from '../tests/server-helpers.js';
import { stuck } from './kube.js';

const guide = readFileSync(join(ROOT, 'docs/guides/deploy.md'), 'utf8').replaceAll('\r\n', '\n');
const sectionOf = (name: string): string => guide.split(`\n## ${name}\n`)[1]?.split('\n## ')[0] ?? '';
/** Finds the one block of a section that has these words. */
const blocksOf = (section: string) => (words: RegExp): string => {
  const found = [...section.matchAll(/^```\w*\n([^]*?)^```$/gm)].flatMap(([, block = '']) => (words.test(block) ? [block] : []));
  assert.equal(found.length, 1, `the guide has one block with ${words}`);
  return found[0] as string;
};
export const [SECTION, COLOURS] = [sectionOf('A cluster: Kubernetes and OpenShift'), sectionOf('Blue and green')];
const [one, colour] = [blocksOf(SECTION), blocksOf(COLOURS)];

export const STEPS = Object.freeze({
  keys: one(/make-signing-key/), secrets: one(/create secret/), claim: one(/PersistentVolumeClaim/), install: one(/^helm install/), upgrade: one(/^helm upgrade .* --timeout 10m$/m),
  backup: one(/create job/), carryOut: one(/createReadStream/), stop: one(/--set stopped=true --set backup\.helper/), carryIn: one(/createWriteStream/), database: one(/^ALTER DATABASE/), restore: one(/--set restore\.file/),
  front: colour(/^helm install ameen-front /m), beside: colour(/^helm install ameen-green /m), look: colour(/port-forward/), back: colour(/^helm upgrade ameen-front .*front\.to=ameen$/m), whoServes: colour(/^serves=\$/m), swap: colour(/^  to=/m), stay: colour(/^ *helm uninstall ameen /m), remove: colour(/^ *helm uninstall ameen-green /m), along: one(/^ *helm upgrade ameen-front /m),
});

/** In a directory that has what the guide asks for, with some words changed, such as `<file>`. Does not hold up this process, and ends early when a pod is stuck: Helm would wait its ten minutes. */
export async function follow(step: keyof typeof STEPS, folder: string, image: string, changes: readonly (readonly [string, string])[] = []): Promise<string> {
  const text = changes.reduce((words, [from, to]) => words.replaceAll(from, to), STEPS[step]);
  const programs = [process.env['HELM'], process.env['KUBECTL']].flatMap((path) => (path === undefined ? [] : [dirname(path)]));
  // A group of its own, so that the end of the shell is the end of Helm.
  const child = spawn('sh', ['-e', '-c', text], { cwd: folder, detached: true, env: { ...process.env, AMEEN_IMAGE: image, serves: 'ameen', PATH: [...programs, process.env['PATH']].join(delimiter) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (said += part.toString()));
  const ended = new Promise<number | null>((resolve, reject) => void child.on('error', reject).on('close', resolve));
  let going = true;
  const watch = (async () => {
    while (going) {
      await pause(3000);
      const why = going && step !== 'secrets' && step !== 'keys' ? await stuck().catch(() => undefined) : undefined;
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
