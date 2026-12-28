/** Two releases of the chart on one database, and a third that leads to one of them (decision 0106). */
import assert from 'node:assert/strict';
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
const [FRONT, ELSEWHERE, STANDBY] = ['front.to="ameen-green"', 'expose.kind="tls-elsewhere"', 'standby=true'];

test('the front is a Service and the way in, and nothing else: to change it starts no pod and touches no database', () => {
  assert.deepEqual(kinds(objects(FRONT)), ['Ingress/shop', 'Service/shop']);
  assert.deepEqual(kinds(objects(FRONT, ELSEWHERE, 'server.split=true', 'server.autoscaling.mode="on"')), ['Service/shop']);
  const [ingress] = objects(FRONT).filter(({ kind }) => kind === 'Ingress') as [Plain];
  assert.equal(ingress['spec'].rules[0].http.paths[0].backend.service.name, 'shop');
});

test('one word leads everybody to the other colour, and its Service names exactly the pods of that one', () => {
  const service = (...set: string[]): Plain => objects(...set).find(({ kind }) => kind === 'Service') as Plain;
  const [green, blue] = [service(FRONT), service('front.to="ameen"')];
  assert.deepEqual(green['spec'].selector, { 'app.kubernetes.io/name': 'ameen', 'app.kubernetes.io/instance': 'ameen-green', 'app.kubernetes.io/component': 'server' });
  assert.deepEqual({ ...blue, spec: { ...blue['spec'], selector: { ...blue['spec'].selector, 'app.kubernetes.io/instance': 'ameen-green' } } }, green, 'nothing else is another');
  // The same labels a release gives its own pods.
  const own = objects().find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'shop-server') as Plain;
  for (const [label, value] of Object.entries(green['spec'].selector)) assert.equal(own['spec'].template.metadata.labels[label], label.endsWith('/instance') ? 'shop' : value);
});

test('a release that waits takes no jobs, makes no backup, has no way in, and its migration only adds', () => {
  for (const split of ['server.split=false', 'server.split=true']) {
    const [waits, serves] = [objects(STANDBY, ELSEWHERE, split), objects(ELSEWHERE, split)];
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

for (const [set, says] of [
  [[STANDBY], /standby: a release that waits beside another has no way in of its own/],
  [[STANDBY, ELSEWHERE, 'backup.helper=true'], /standby: the backups belong to the release that serves/],
  [['front.to="shop"'], /front\.to must name another release/],
  [[FRONT, ELSEWHERE, STANDBY], /front\.to makes only the way in/],
  [[FRONT, 'stopped=true'], /front\.to makes only the way in/],
  [['front.to="Not A Name"'], /schema|don't meet the specifications/],
  [['front.name="x"'], /schema|don't meet the specifications/],
] as const) test(`refused: ${set.join(', ')}`, () => assert.match(refusal(...set), says));
