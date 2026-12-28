/** Two releases of the chart on one database, and a third that leads to one of them (decision 0106). */
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openChart } from '../lib/helm.mjs';
import { containersOf, podOf } from '../lib/restricted.mjs';

type Plain = Record<string, any>;
const chart = openChart();
after(() => chart.close());

const known = new Map<string, Plain[]>();
function objects(...set: string[]): Plain[] {
  const name = set.join('\n');
  if (!known.has(name)) known.set(name, chart.objects(chart.render({ set })));
  return known.get(name) as Plain[];
}
const kinds = (all: readonly Plain[]): string[] => all.map(({ kind, metadata }) => `${kind}/${metadata.name}`).sort();
const variable = (object: Plain, name: string): unknown => containersOf(podOf(object as never) as never).find((one) => one['name'] === 'server')?.['env'].find((one: Plain) => one['name'] === name)?.value;
const refusal = (...set: string[]): string => {
  try {
    chart.render({ set });
  } catch (error) {
    return String(error);
  }
  return 'it was rendered';
};
const [NAMED, ELSEWHERE, SCALES] = ['front.name="the-front"', 'expose.kind="tls-elsewhere"', 'server.autoscaling.mode="on"'];
/** This release is the front, or it is the colour that waits. */
const [FRONT, STANDBY] = [['front.name="shop"', 'front.to="ameen-green"'], [NAMED, 'standby=true']] as const;

test('the front is the way in and the scaling of whoever serves, and nothing else: to change it starts no pod and touches no database', () => {
  assert.deepEqual(kinds(objects(...FRONT)), ['Ingress/shop', 'Service/shop']);
  assert.deepEqual(kinds(objects(...FRONT, ELSEWHERE, 'server.split=true')), ['Service/shop']);
  const scaled = objects(...FRONT, ELSEWHERE, SCALES);
  assert.deepEqual(kinds(scaled), ['HorizontalPodAutoscaler/shop-server', 'Service/shop']);
  assert.equal(scaled.find(({ kind }) => kind === 'HorizontalPodAutoscaler')?.['spec'].scaleTargetRef.name, 'ameen-green-server');
  const [ingress] = objects(...FRONT).filter(({ kind }) => kind === 'Ingress') as [Plain];
  assert.equal(ingress['spec'].rules[0].http.paths[0].backend.service.name, 'shop');
});

test('where a front is named, no other release has a way in, whatever its command says, and nobody takes pods from one that is left', () => {
  for (const more of [[], ['standby=true'], ['server.split=true']]) {
    const all = objects(NAMED, SCALES, ...more);
    assert.ok(!all.some(({ kind }) => ['Ingress', 'Route', 'HorizontalPodAutoscaler'].includes(kind)), kinds(all).join());
    // No autoscaler looks after it yet, so it says itself with how many it begins. What an upgrade says is tried in tools/cluster.
    assert.equal((all.find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'shop-server') as Plain)['spec'].replicas, 2);
  }
  const alone = kinds(objects(SCALES));
  assert.ok(alone.includes('Ingress/shop') && alone.includes('HorizontalPodAutoscaler/shop-server'), 'and without a front it has both');
});

test('one word leads everybody to the other colour, and its Service names exactly the pods of that one', () => {
  const service = (...set: string[]): Plain => objects(...set).find(({ kind }) => kind === 'Service') as Plain;
  const [green, blue] = [service(...FRONT), service('front.name="shop"', 'front.to="ameen"')];
  assert.deepEqual(green['spec'].selector, { 'app.kubernetes.io/name': 'ameen', 'app.kubernetes.io/instance': 'ameen-green', 'app.kubernetes.io/component': 'server' });
  assert.deepEqual({ ...blue, spec: { ...blue['spec'], selector: { ...blue['spec'].selector, 'app.kubernetes.io/instance': 'ameen-green' } } }, green, 'nothing else is another');
  // The same labels a release gives its own pods.
  const own = objects().find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'shop-server') as Plain;
  for (const [label, value] of Object.entries(green['spec'].selector)) assert.equal(own['spec'].template.metadata.labels[label], label.endsWith('/instance') ? 'shop' : value);
});

test('a release that waits takes no jobs, makes no backup, has no way in, and its migration only adds', () => {
  for (const split of ['server.split=false', 'server.split=true']) {
    const [waits, serves] = [objects(...STANDBY, split), objects(split)];
    const deployments = waits.filter(({ kind }) => kind === 'Deployment');
    assert.deepEqual(deployments.map((one) => [one['metadata'].name, variable(one, 'ROLE'), one['spec'].replicas]), [['shop-server', 'edge', 2]]);
    assert.ok(serves.some((one) => one['kind'] === 'Deployment' && ['all', 'worker'].includes(String(variable(one, 'ROLE')))), 'and without the word somebody does them');
    assert.ok(!waits.some(({ kind }) => ['CronJob', 'Ingress', 'Route'].includes(kind)) && serves.some(({ kind }) => kind === 'CronJob'));
    assert.equal(waits.filter(({ kind }) => kind === 'PodDisruptionBudget').length, 1);
    const args = (all: readonly Plain[]): unknown => containersOf(podOf(all.find(({ metadata }) => metadata.name === 'shop-migrate') as never) as never)[0]?.['args'];
    assert.deepEqual([args(waits), args(serves)], [['tools/migrate.mjs', '--expand-only'], ['tools/migrate.mjs']]);
    // The walls around its pods are those of every release.
    assert.deepEqual(kinds(waits.filter(({ kind }) => kind === 'NetworkPolicy')), kinds(serves.filter(({ kind }) => kind === 'NetworkPolicy')));
  }
});

test('the chart of a release takes its own image and no other, from the registry that you name', () => {
  const [file, digest] = [join(chart.base, 'ameen/Chart.yaml'), `sha256:${'c'.repeat(64)}`];
  const before = readFileSync(file, 'utf8');
  writeFileSync(file, `${before.trimEnd()}\nannotations:\n  ameen/image-digest: ${digest}\n`);
  try {
    assert.match(refusal(), /image: your values name another image than this chart, which is for sha256:c{64}\. Take image\.digest/);
    assert.match(refusal('image.digest=""', 'image.acceptTag="1.2.3"'), /image: your values name another image/);
    const own = chart.objects(chart.render({ set: [`image.digest="${digest}"`, 'image.name="mine.example/ameen"'] }));
    for (const one of own.filter(({ kind }) => ['Deployment', 'Job', 'CronJob'].includes(kind))) for (const { image } of containersOf(podOf(one as never) as never) as Plain[]) assert.equal(image, `mine.example/ameen@${digest}`);
  } finally {
    writeFileSync(file, before);
  }
});

test('a command that must not bring another release refuses where another one runs, where none does, and where nobody was asked', () => {
  assert.match(refusal('sameRelease=true'), /sameRelease: nothing runs, and this would bring \S+\. Go into the directory of the release that runs/);
  // `helm template` asks no cluster, so what one would answer is given by hand here; tools/cluster asks a real one.
  const image = containersOf(podOf(objects().find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'shop-server') as never) as never).find((one) => one['name'] === 'server')?.['image'] as string;
  const file = join(chart.base, 'ameen/templates/tried.yaml');
  const answers = (...containers: object[]): string => {
    const deployment = JSON.stringify({ spec: { template: { spec: { containers } } } });
    writeFileSync(file, `kind: Tried\nmetadata: { name: tried }\nsaid: {{ include "ameen.same" (list . (fromJson \`${deployment}\`)) | quote }}\n`);
    return String(chart.objects(chart.render()).find(({ kind }) => kind === 'Tried')?.['said']);
  };
  try {
    assert.equal(answers({ name: 'reader', image: 'other' }, { name: 'server', image }), '');
    assert.match(answers({ name: 'reader', image }, { name: 'server', image: 'registry.example/other' }), /^sameRelease: registry\.example\/other runs, and this would bring /);
    assert.match(answers(), /nothing runs/);
  } finally {
    rmSync(file);
  }
});

for (const [set, says] of [
  [['standby=true'], /standby: a release waits beside another only where a third is the way in \(front\.name\)/],
  [[...STANDBY, 'backup.helper=true'], /standby: the backups belong to the release that serves/],
  [['front.name="shop"'], /front\.to must say to which release this one leads/],
  [['front.name="shop"', 'front.to="shop"'], /front\.to must name another release/],
  [['front.to="ameen-green"'], /front\.to is for the release that is the front \(front\.name: none is named\), and this is shop/],
  [[NAMED, 'front.to="ameen-green"'], /front\.to is for the release that is the front \(front\.name: the-front\), and this is shop/],
  [[...FRONT, 'standby=true'], /front\.to makes only the way in/],
  [[...FRONT, 'stopped=true'], /front\.to makes only the way in/],
  [['front.name="shop"', 'front.to="Not A Name"'], /schema|don't meet the specifications/],
  [['front.named="x"'], /schema|don't meet the specifications/],
] as const) test(`refused: ${set.join(', ')}`, () => assert.match(refusal(...set), says));
