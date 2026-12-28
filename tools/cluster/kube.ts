/** `kubectl` and `helm`, as an operator types them, on the cluster of KUBECONFIG. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';

type Plain = Record<string, any>;
const [KUBECTL, HELM] = [process.env['KUBECTL'] ?? 'kubectl', process.env['HELM'] ?? 'helm'];
export const NODE = '/nodejs/bin/node';
/** The release and its namespace as in the guide, and the one with the database, which is the customer's own and none of the chart's. */
export const [RELEASE, SPACE, DATA] = ['ameen', 'ameen', 'ameen-test-data'];

export interface Done {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export const tryKubectl = (args: readonly string[], input?: string): Done => spawnSync(KUBECTL, [...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(input === undefined ? {} : { input }) });

export function kubectl(args: readonly string[], input?: string): string {
  const { status, stdout, stderr } = tryKubectl(args, input);
  assert.equal(status, 0, `kubectl ${args.join(' ').slice(0, 120)}: ${stdout}${stderr}`);
  return stdout;
}
export const inSpace = (...args: string[]): string => kubectl(['--namespace', SPACE, ...args]);
export const apply = (objects: readonly Plain[]): string => kubectl(['apply', '--filename', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }));

/** Does not hold up this process, whose servers the cluster speaks with meanwhile. */
export function helm(...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(HELM, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (said += part.toString()));
    child.on('error', reject).on('close', (code) => (code === 0 ? resolve(said) : reject(new Error(`helm ${args[0]}: ${said}`))));
  });
}

/** Also while this process must go on. */
export function kubectlLater(...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(KUBECTL, ['--namespace', SPACE, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (part: Buffer) => (said += part.toString()));
    child.on('error', reject).on('close', (code) => (code === 0 ? resolve(said) : reject(new Error(`kubectl ${args.join(' ').slice(0, 120)}: ${said}`))));
  });
}

/** The pods of a part of the release that are not on their way out. */
export function pods(component: string, release = RELEASE): Plain[] {
  const { items } = JSON.parse(inSpace('get', 'pods', '--output', 'json', '--selector', `app.kubernetes.io/instance=${release},app.kubernetes.io/component=${component}`)) as { items: Plain[] };
  return items.filter(({ metadata, status }) => metadata.deletionTimestamp === undefined && status.phase === 'Running');
}
export const nameOf = (pod: Plain | undefined): string => {
  assert.ok(pod, 'there is no such pod');
  return String(pod['metadata'].name);
};

/** Runs a small program in a container and returns what it says. `under`: a command before it. */
export const inside = (pod: string, container: string, program: string, under: readonly string[] = [NODE]): string => inSpace('exec', pod, '--container', container, '--', ...under, '-e', program);

/** Why a container of the release will not come up by itself any more, or nothing. */
export async function stuck(): Promise<string | undefined> {
  const { items } = JSON.parse(await kubectlLater('get', 'pods', '--output', 'json')) as { items: Plain[] };
  for (const { metadata, status } of items) {
    for (const { name, restartCount, state } of [...(status.initContainerStatuses ?? []), ...(status.containerStatuses ?? [])] as Plain[]) {
      const reason = String(state?.waiting?.reason ?? '');
      if ((reason === 'CrashLoopBackOff' && restartCount >= 2) || /^(ImagePullBackOff|ErrImageNeverPull|InvalidImageName|CreateContainerConfigError)$/.test(reason)) return `${metadata.name}, container ${name}: ${reason}`;
    }
  }
  return undefined;
}

/** What an operator would look at when something is wrong: the words of our own programs first. No secret is among it. */
export function lookAround(): string {
  const names = tryKubectl(['--namespace', SPACE, 'get', 'pods', '--output', 'name']).stdout.split('\n').filter((name) => name !== '');
  const logs = (name: string, ...more: string[]): string[] => ['--namespace', SPACE, 'logs', name, '--all-containers', '--prefix', '--ignore-errors', '--tail', '40', ...more];
  const looks = [
    ...names.flatMap((name) => [logs(name), logs(name, '--previous')]),
    ['--namespace', SPACE, 'get', 'pods,jobs', '--output', 'wide'], ['--namespace', SPACE, 'get', 'events', '--sort-by', '.lastTimestamp'], ['--namespace', SPACE, 'describe', 'pods'],
    ['--namespace', DATA, 'get', 'pods', '--output', 'wide'], ['--namespace', DATA, 'logs', '--selector', 'app=postgres', '--tail', '40'],
  ];
  return looks.map((args) => {
    const { stdout, stderr } = tryKubectl(args);
    return `== kubectl ${args.join(' ')}\n${stdout.slice(-12_000)}${stderr.slice(-2000)}`;
  }).join('\n');
}
