/** What the pods of the release can reach, tried from inside them, and what others can reach of them. */
import assert from 'node:assert/strict';
import { FILTERED, SMALL_PDF, askReader, reachOut } from '../lib/image-probes.mjs';
import { breachesOf } from '../lib/restricted.mjs';
import { DATA, NODE, SPACE, apply, inside, inSpace, kubectl, nameOf, pods, tryKubectl } from './kube.js';

type Plain = Record<string, any>;
type Target = [name: string, host: string, port: number];
const HOLDS = ['-e', 'setInterval(() => undefined, 1e6)'];
const addressOf = (namespace: string, service: string): string => kubectl(['--namespace', namespace, 'get', 'service', service, '--output', 'jsonpath={.spec.clusterIP}']);

/** The rules are kept by Kubernetes itself, and the pods that run are the ones that were looked at. */
export function checkRules(): void {
  const running = [...pods('server')];
  assert.ok(running.length >= 2);
  assert.deepEqual(breachesOf(running as never, 'restricted'), []);
  const breach = { apiVersion: 'v1', kind: 'Pod', metadata: { namespace: SPACE, name: 'breach' }, spec: { containers: [{ name: 'breach', image: 'none', securityContext: { privileged: true } }] } };
  const { status, stderr } = tryKubectl(['apply', '--filename', '-'], JSON.stringify(breach));
  assert.ok(status !== 0 && /violates PodSecurity "restricted/.test(stderr), stderr);
  const spread = new Set(running.map(({ spec }: Plain) => spec.nodeName));
  assert.equal(spread.size, 2, 'the pods are on two nodes');
}

/** The reader shares its network with the server, and gets no socket to it: not to the server itself, not to the cluster, not to anybody. */
export function checkReader(here: string, port: number): void {
  for (const pod of pods('server')) {
    const name = nameOf(pod);
    const other = pods('server').find(({ metadata }) => metadata.name !== name);
    const targets: Target[] = [['loopback', '127.0.0.1', 8080], ['own', pod['status'].podIP, 8080], ['neighbour', other?.['status'].podIP, 8080], ['cluster', addressOf('default', 'kubernetes'), 443], ['names', addressOf('kube-system', 'kube-dns'), 53], ['database', addressOf(DATA, 'postgres'), 5432], ['world', here, port], ['metadata', '169.254.169.254', 80], ['internet', '1.1.1.1', 443]];
    const { names, ...found } = JSON.parse(inside(name, 'reader', reachOut(targets), FILTERED)) as Record<string, string>;
    assert.deepEqual(new Set(Object.values(found)), new Set(['EAFNOSUPPORT']), JSON.stringify(found));
    assert.match(String(names), /^EAI_AGAIN$|^ENOTFOUND$/);
    // Without the filter the same program gets through, in the same container: it is the filter that stops it. The reader has it.
    assert.equal((JSON.parse(inside(name, 'reader', reachOut([['loopback', '127.0.0.1', 8080]]))) as Plain)['loopback'], 'OPEN');
    const filters = (whose: string): number => Number(/^Seccomp_filters:\s*(\d+)$/m.exec(inside(name, 'reader', `console.log(require('node:fs').readFileSync('/proc/${whose}/status', 'utf8'))`))?.[1]);
    assert.equal(filters('1'), filters('self') + 1);
    assert.match(inside(name, 'server', askReader('# Fees\n\nA copy costs five.')), /"closed":true[\s\S]*A copy costs five/);
    assert.match(inside(name, 'server', askReader(SMALL_PDF, 'pdf')), /A copy costs seven/);
  }
}

/** The network policies of the chart, where the plugin of this cluster keeps them: which it does is what this shows. */
export function checkNetwork(image: string, here: string, port: number): void {
  const [server] = pods('server');
  const name = nameOf(server);
  const targets: Target[] = [['database', addressOf(DATA, 'postgres'), 5432], ['world', here, port], ['cluster', addressOf('default', 'kubernetes'), 443], ['metadata', '169.254.169.254', 80], ['internet', '1.1.1.1', 443]];
  const found = JSON.parse(inside(name, 'server', reachOut(targets))) as Record<string, string>;
  assert.deepEqual([found['database'], found['world']], ['OPEN', 'OPEN'], JSON.stringify(found));
  for (const shut of ['cluster', 'metadata', 'internet']) assert.notEqual(found[shut], 'OPEN', `${shut}: ${JSON.stringify(found)}`);

  // Another tenant of the cluster: it reaches the database, which no policy guards here, and not the server.
  apply([{ apiVersion: 'v1', kind: 'Pod', metadata: { namespace: DATA, name: 'stranger' }, spec: { automountServiceAccountToken: false, containers: [{ name: 'stranger', image, command: [NODE, ...HOLDS] }] } }]);
  kubectl(['--namespace', DATA, 'wait', '--for=condition=Ready', 'pod/stranger', '--timeout=120s']);
  const reached = JSON.parse(kubectl(['--namespace', DATA, 'exec', 'stranger', '--', NODE, '-e', reachOut([['database', addressOf(DATA, 'postgres'), 5432], ['pod', server?.['status'].podIP, 8080], ['service', addressOf(SPACE, 'ameen'), 8080]])])) as Record<string, string>;
  assert.equal(reached['database'], 'OPEN', JSON.stringify(reached));
  for (const shut of ['pod', 'service']) assert.notEqual(reached[shut], 'OPEN', `${shut}: ${JSON.stringify(reached)}`);
  assert.ok(!inSpace('get', 'pods', '--output', 'name').includes('stranger'));
}

/** With the way to the internet open: the policy is there, and what is private stays shut. Returns what the internet says; this runner may have none. */
export function checkWayOut(): string {
  const { items } = JSON.parse(inSpace('get', 'networkpolicies', '--output', 'json')) as { items: Plain[] };
  assert.ok(items.some(({ spec }) => spec.egress?.some(({ to }: Plain) => to?.some(({ ipBlock }: Plain) => ipBlock?.cidr === '::/0'))), 'the policy is applied');
  const found = JSON.parse(inside(nameOf(pods('server')[0]), 'server', reachOut([['cluster', addressOf('default', 'kubernetes'), 443], ['metadata', '169.254.169.254', 80], ['internet', '1.1.1.1', 443]]))) as Record<string, string>;
  for (const shut of ['cluster', 'metadata']) assert.notEqual(found[shut], 'OPEN', `${shut}: ${JSON.stringify(found)}`);
  return String(found['internet']);
}
