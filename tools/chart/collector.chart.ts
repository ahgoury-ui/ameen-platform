/** Telemetry in a cluster: the way to the collector is open when one is named, to that one alone, and its credential is a file. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { configFromEnv, loadConfig } from '@ameen/kernel';
import { checkConfig } from '../../packages/server/src/preflight.js';
import { KUBERNETES, openChart } from '../lib/helm.mjs';
import { containersOf, podOf } from '../lib/restricted.mjs';

type Plain = Record<string, any>;
const chart = openChart();
after(() => chart.close());

const PEER = '{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"monitoring"}},"podSelector":{"matchLabels":{"app":"collector"}}}';
const INSIDE = ['telemetry.endpoint="http://collector.monitoring:4318"', `network.collector.to=[${PEER}]`];
const OUTSIDE = ['telemetry.endpoint="https://collector.example"', 'telemetry.headers={"name":"ameen-collector","key":"headers"}'];
const objects = (set: readonly string[]): Plain[] => chart.objects(chart.render({ set }));
const policies = (all: readonly Plain[]): Plain[] => all.filter(({ kind }) => kind === 'NetworkPolicy');
const told = (all: readonly Plain[], name: string, of = 'server'): Record<string, string> => {
  const pod = podOf(all.find(({ kind, metadata }) => ['Deployment', 'Job', 'CronJob'].includes(kind) && metadata.name === name) as never);
  const program = containersOf(pod as never).find((one) => one['name'] === of) as Plain;
  return Object.fromEntries(program['env'].map(({ name: key, value }: Plain) => [key, value]));
};
function refusal(set: readonly string[]): string {
  try {
    chart.render({ set });
  } catch (error) {
    return String(error);
  }
  return 'it was rendered';
}

test('nobody named a collector: nothing is sent, and no way to one is open', () => {
  const all = objects([]);
  assert.deepEqual(Object.keys(told(all, 'shop-server')).filter((name) => name.startsWith('TELEMETRY')), []);
  assert.deepEqual(policies(all).filter(({ metadata }) => /collector/.test(metadata.name)), []);
});

test('a collector in the cluster: only the pods that serve and work reach it, there and at its port alone', () => {
  const without = policies(objects(['server.split=true']));
  const all = objects([...INSIDE, 'server.split=true']);
  const more = policies(all).filter(({ metadata }) => !without.some((one) => one['metadata'].name === metadata.name));
  assert.deepEqual(more.map(({ metadata }) => metadata.name), ['shop-collector']);
  assert.deepEqual(policies(all).filter((one) => !more.includes(one)), without, 'the others are as they were');
  assert.deepEqual(more[0]?.['spec'], {
    podSelector: { matchLabels: { 'app.kubernetes.io/name': 'ameen', 'app.kubernetes.io/instance': 'shop' }, matchExpressions: [{ key: 'app.kubernetes.io/component', operator: 'In', values: ['server', 'worker'] }] },
    policyTypes: ['Egress'],
    egress: [{ to: [JSON.parse(PEER)], ports: [{ protocol: 'TCP', port: 4318 }] }],
  });
  assert.deepEqual(policies(objects([...INSIDE, 'network.collector.port=14318'])).find(({ metadata }) => metadata.name === 'shop-collector')?.['spec'].egress[0].ports, [{ protocol: 'TCP', port: 14318 }]);
});

test('every pod that serves or works is told of the collector as the server accepts it in production, and nobody else is', () => {
  const all = objects([...OUTSIDE, 'telemetry.sampleRatio=0.1', 'server.split=true']);
  for (const name of ['shop-server', 'shop-worker']) {
    const config = loadConfig(configFromEnv(told(all, name)));
    checkConfig(config);
    const { exporter, endpoint, headersRef, sampleRatio } = config.telemetry;
    assert.deepEqual([exporter, endpoint, headersRef, sampleRatio], ['otlp', 'https://collector.example', 'file:collector-headers', 0.1], name);
  }
  for (const [name, of] of [['shop-server', 'reader'], ['shop-migrate', 'migrate'], ['shop-backup', 'backup']] as const) assert.ok(!Object.keys(told(all, name, of)).some((key) => key.startsWith('TELEMETRY')), of);
  assert.deepEqual(policies(all).filter(({ metadata }) => /collector/.test(metadata.name)), [], 'the way out to public addresses is the way to it');
});

test('the credential of the collector is a file of an existing Secret, only where one is named', () => {
  const sources = (set: readonly string[]): Plain[] => {
    const pod = podOf(objects(set).find(({ kind, metadata }) => kind === 'Deployment' && metadata.name === 'shop-server') as never) as Plain;
    return pod['spec'].volumes.find(({ name }: Plain) => name === 'secrets').projected.sources.map(({ secret }: Plain) => secret);
  };
  assert.deepEqual(sources(OUTSIDE).filter(({ name }) => name === 'ameen-collector'), [{ name: 'ameen-collector', items: [{ key: 'headers', path: 'collector-headers' }] }]);
  assert.ok(!sources(INSIDE).some(({ items }) => items[0].path === 'collector-headers'));
  assert.equal(told(objects(INSIDE), 'shop-server')['TELEMETRY_HEADERS_REF'], undefined);
});

test('Kubernetes knows every field of it', () => {
  const { status, stdout, stderr } = chart.kubeconform(chart.render({ set: [...INSIDE, 'server.split=true'] }), KUBERNETES.oldest);
  assert.equal(status, 0, `${stdout}${stderr}`);
});

const [INSIDE_ENDPOINT = '', INSIDE_PEER = ''] = INSIDE;
const REFUSED: readonly (readonly [string, readonly string[], RegExp])[] = [
  ['a collector that no pod could reach', [INSIDE_ENDPOINT], /network\.collector\.to must say where the collector is/],
  ['a public one where the way out is closed', ['telemetry.endpoint="https://collector.example"', 'network.internet=false'], /network\.collector\.to must say/],
  ['a public one at another port', ['telemetry.endpoint="https://collector.example:4318"'], /network\.collector\.to must say/],
  ['a way to a collector that nobody named', [INSIDE_PEER], /network\.collector\.to is for telemetry\.endpoint/],
  ['a credential for nobody', ['telemetry.headers.name="ameen-collector"'], /telemetry\.headers is for telemetry\.endpoint/],
  ['a credential in the clear', [...INSIDE, 'telemetry.headers.name="ameen-collector"'], /telemetry\.headers needs an https/],
  ['a way to everybody', [INSIDE_ENDPOINT, 'network.collector.to=[{"namespaceSelector":{}}]'], /network\.collector\.to names everybody/],
  ['a second file of that name', [...OUTSIDE, 'secrets.more=[{"name":"a","key":"b","as":"collector-headers"},{"name":"a","key":"b","as":"model-key"}]'], /two files the name collector-headers/],
];
for (const [what, set, says] of REFUSED) test(`refused: ${what}`, () => assert.match(refusal(set), says));

test('a name or an address inside is not a public one, at port 443 with https as little as anywhere: the way out does not lead there', () => {
  const endpoint = (host: string): string => `telemetry.endpoint="https://${host}"`;
  const inside = ['collector', 'collector.monitoring.svc', 'Collector.Monitoring.SVC', 'collector.monitoring.svc.', 'collector.monitoring.svc.cluster.local/otlp', 'collector.local', 'collector.corp.internal',
    '10.1.2.3', '172.16.0.1', '172.31.0.1', '192.168.1.1', '100.64.0.1', '100.127.0.1', '127.0.0.1', '169.254.169.254'];
  for (const host of inside) {
    assert.match(refusal([endpoint(host)]), /network\.collector\.to must say where the collector is/, host);
  }
  for (const host of ['collector.example', 'svc.example', '10.example', '172.32.0.1', '100.128.0.1']) assert.equal(refusal([endpoint(host)]), 'it was rendered', host);
  assert.equal(refusal([endpoint('collector.monitoring.svc'), INSIDE_PEER]), 'it was rendered', 'with the way to it');
});

test('not in the schema: a path of one signal, an address with a password, a share above one, and the same by way of environment', () => {
  for (const set of ['telemetry.endpoint="https://collector.example/v1/traces"', 'telemetry.endpoint="https://user:password@collector.example"', 'telemetry.endpoint="collector:4318"', 'telemetry.sampleRatio=2', 'telemetry.password="x"', 'environment={"TELEMETRY_ENDPOINT":"https://collector.example"}']) assert.match(refusal([set]), /schema|don't meet the specifications/, set);
});
