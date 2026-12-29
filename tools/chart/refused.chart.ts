/** What the chart does not render: whatever would start something insecure or something that cannot work. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { openChart } from '../lib/helm.mjs';

const chart = openChart();
after(() => chart.close());

function refusal(options: Parameters<typeof chart.render>[0]): string {
  try {
    chart.render(options);
  } catch (error) {
    return String(error);
  }
  return 'it was rendered';
}

test('without a word of the operator nothing is rendered, and everything that is missing is named at once', () => {
  const said = refusal({ files: [], packKeys: '' });
  for (const missing of ['image.name', 'image.digest', 'reader.mode', 'secrets.database.name', 'secrets.databaseOwner.name', 'secrets.signingKey.name', 'secrets.wrappingKey.name', 'secrets.apiKeyPepper.name', 'model.provider', 'settings', 'packKeys', 'trustedProxies', 'expose.kind', 'network.ingressFrom', 'network.database.to']) assert.ok(said.includes(`- ${missing} must`), `${missing}: ${said}`);
});

/** Each is the example with one thing changed. */
const REFUSED: readonly (readonly [string, RegExp])[] = [
  ['reader.mode=""', /reader\.mode must say where documents of strangers are read/],
  ['image.digest=""', /image\.digest must say which image/],
  ['image.acceptTag="latest"', /and not both/],
  ['secrets.database.name=""', /secrets\.database\.name must name an existing Secret/],
  ['secrets.databaseOwner.name=""', /secrets\.databaseOwner\.name must/],
  ['secrets.signingKey.name=""', /secrets\.signingKey\.name must/],
  // Without it the server would not start: it seals what it stores under the keys this one wraps.
  ['secrets.wrappingKey.name=""', /secrets\.wrappingKey\.name must/],
  ['secrets.more=[{"name":"a","key":"b","as":"wrapping-key"},{"name":"a","key":"b","as":"model-key"}]', /two files the name wrapping-key/],
  ['secrets.more=[]', /file:model-key is named by the settings or the routes, and secrets\.more has no Secret for it/],
  ['settings={"apiKeyPeppers":["file:another"]}', /file:another is named/],
  ['secrets.more=[{"name":"a","key":"b","as":"signing-key"},{"name":"a","key":"b","as":"model-key"}]', /two files the name signing-key/],
  ['expose.kind=""', /expose\.kind must say who has the certificates/],
  ['expose.ingress.tlsSecret=""', /tlsSecret must name the Secret with the certificate/],
  ['expose.hosts=[]', /expose\.hosts must list/],
  ['trustedProxies=[]', /trustedProxies must list/],
  ['trustedProxies=["none","10.0.0.1"]', /says none and names proxies/],
  ['network.database.to=[]', /network\.database\.to must say/],
  ['network.ingressFrom=[]', /network\.ingressFrom must say/],
  ['network.ingressFrom=[{}]', /an empty peer would be everybody/],
  ['network.ingressFrom=[{"namespaceSelector":{}}]', /network\.ingressFrom names everybody/],
  ['network.ingressFrom=[{"namespaceSelector":{"matchLabels":{}},"podSelector":{}}]', /network\.ingressFrom names everybody/],
  ['network.ingressFrom=[{"namespaceSelector":{},"podSelector":{"matchLabels":{"app":"x"}}}]', /network\.ingressFrom names everybody/],
  ['network.ingressFrom=[{"namespaceSelector":{"matchExpressions":[{"key":"kubernetes.io/metadata.name","operator":"Exists"}]}}]', /network\.ingressFrom names everybody/],
  ['network.ingressFrom=[{"ipBlock":{"cidr":"0.0.0.0/0"}}]', /network\.ingressFrom names everybody/],
  ['network.database.to=[{"ipBlock":{"cidr":"128.0.0.0/1"}}]', /network\.database\.to names everybody/],
  ['network.dns.to=[{"namespaceSelector":{}}]', /network\.dns\.to names everybody/],
  ['network.dns.to=[{}]', /an empty peer would be everybody/],
  ['network.alsoTo=[{"to":[{"ipBlock":{"cidr":"::/0"}}]}]', /network\.alsoTo names everybody/],
  ['model.provider="mock"', /mock answers without a model/],
  ['model.provider="other"', /modelRoutes has no provider other/],
  ['backup.claim=""', /backup\.claim must name/],
  ['backup.encryptionKey.name=""', /backup\.encryptionKey\.name must/],
  ['reader={"mode":"none","modelsClaim":"models"}', /reader\.modelsClaim is for reader\.mode closed/],
  ['restore.file="ameen-20261228T072618144Z.backup"', /restore\.file needs stopped/],
  ['server.replicas=8', /autoscaling\.max is less than/],
  ['server.autoscaling.max=1', /autoscaling\.max is less than/],
];
/** By the schema: words nobody knows, and values of the wrong kind. */
const UNKNOWN: readonly string[] = ['reader.mode="open"', 'reader.mod="closed"', 'server.replicas=0', 'server.replicas="2"', 'server.privileged=true', 'expose.kind="http"', 'trustedProxies=["0.0.0.0/0"]', 'image.digest="sha256:12"', 'secrets.database.value="postgres://ameen:password@db/ameen"', 'password="x"', 'platform="docker"', 'reader.memory="lots"', 'network.enabled=false', 'stopped="yes"', 'restore.file="../x"', 'network.alsoTo=[{}]', 'network.alsoTo=[{"to":[]}]', 'network.ingressFrom=[{"namespaceSelektor":{}}]', 'network.ingressFrom=[{"namespaceSelector":null}]', 'network.acceptEverybody=["reader"]', 'environment={"READ_WITHOUT_WALLS":"accept"}', 'environment={"DATABASE_URL":"postgres://ameen:password@db/ameen"}'];

for (const [set, says] of REFUSED) test(`refused: ${set.slice(0, 80)}`, () => assert.match(refusal({ set: [set] }), says));
for (const set of UNKNOWN) test(`not in the schema: ${set}`, () => assert.match(refusal({ set: [set] }), /schema|don't meet the specifications/));

test('more pods than autoscaling.max are fine where nothing scales, and a restore needs the volume and the key of the backups', () => {
  assert.match(chart.render({ set: ['server.replicas=8', 'server.autoscaling.mode="off"'] }), /replicas: 8/);
  assert.match(refusal({ set: ['stopped=true', 'restore.file="ameen-20261228T072618144Z.backup"', 'backup.enabled=false'] }), /restore\.file needs backup\.enabled/);
});

test('everybody is let through only where the operator says so by the name of the place', () => {
  const [everybody, both] = ['[{"ipBlock":{"cidr":"0.0.0.0/0"}}]', 'network.acceptEverybody=["ingressFrom"]'];
  assert.match(chart.render({ set: [`network.ingressFrom=${everybody}`, both] }), /cidr: 0\.0\.0\.0\/0/);
  assert.match(refusal({ set: [`network.ingressFrom=${everybody}`, `network.database.to=${everybody}`, both] }), /network\.database\.to names everybody/);
});

test('keys of a release that are not JSON are refused', () => assert.match(refusal({ packKeys: 'nonsense' }), /packKeys is not JSON/));
