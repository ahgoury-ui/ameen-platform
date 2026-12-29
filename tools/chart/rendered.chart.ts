/** What the chart makes: pods with every wall, and a server that accepts what it is told. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { configFromEnv, loadConfig } from '@ameen/kernel';
import { loadGatewayConfig } from '@ameen/model-gateway';
import { checkConfig, checkRoutes } from '../../packages/server/src/preflight.js';
import { parseOperatorSettings } from '../../packages/server/src/settings.js';
import { STEPS } from '../cluster/guide.js';
import { KUBERNETES, openChart } from '../lib/helm.mjs';
import { exceptsOutside } from '../lib/network-policies.mjs';
import { breachesOf, containersOf, podOf } from '../lib/restricted.mjs';

type Plain = Record<string, any>;
const chart = openChart();
after(() => chart.close());

const KUBE = ['examples/kubernetes.yaml'];
const OPENSHIFT = [...KUBE, 'examples/openshift.yaml'];
const SPLIT = 'server.split=true';
const texts = new Map<string, string>();
const known = new Map<string, Plain[]>();
/** Rendered once for all tests. */
function text(files = KUBE, set: readonly string[] = [], apis: readonly string[] = []): string {
  const name = JSON.stringify([files, set, apis]);
  if (!texts.has(name)) texts.set(name, chart.render({ files, set, apis }));
  return texts.get(name) as string;
}
function objects(files = KUBE, set: readonly string[] = [], apis: readonly string[] = []): Plain[] {
  const name = JSON.stringify([files, set, apis]);
  if (!known.has(name)) known.set(name, chart.objects(text(files, set, apis)));
  return known.get(name) as Plain[];
}
const one = (all: readonly Plain[], kind: string, name: string): Plain => {
  const found = all.find((object) => object['kind'] === kind && object['metadata'].name === name);
  assert.ok(found, `${kind}/${name} is not among ${all.map((object) => `${object['kind']}/${object['metadata'].name}`).join(', ')}`);
  return found;
};
const container = (object: Plain, name: string): Plain => containersOf(podOf(object) as never).find((candidate) => candidate['name'] === name) as Plain;
const environment = (of: Plain): Record<string, string> => Object.fromEntries(of['env'].map(({ name, value }: Plain) => [name, value]));

const RESTORING = ['stopped=true', 'backup.helper=true', 'restore.file="ameen-20261228T072618144Z.backup"'];

/** Every shape the pods can have. */
const SHAPES: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ['Kubernetes', KUBE, []], ['Kubernetes, in two kinds of pod, with pictures', KUBE, [SPLIT, 'reader.modelsClaim="models"']], ['OpenShift', OPENSHIFT, []],
  ['OpenShift, in two kinds of pod, with pictures', OPENSHIFT, [SPLIT, 'reader.modelsClaim="models"']], ['OpenShift, read by the server itself', OPENSHIFT, ['reader.mode="accept-without-walls"']],
  ['Kubernetes, while a backup is restored', KUBE, RESTORING], ['OpenShift, while a backup is restored', OPENSHIFT, RESTORING],
];

for (const [name, files, set] of SHAPES) {
  test(`${name}: no pod breaks the rules of a restricted cluster`, () => {
    const all = objects([...files], set);
    assert.ok(all.filter((object) => podOf(object as never)).length >= 3);
    assert.deepEqual(breachesOf(all as never, 'restricted'), []);
    if (files === OPENSHIFT) assert.deepEqual(breachesOf(all as never, 'restricted-v2'), []);
  });
}

test('what is right for Kubernetes breaks the rules of OpenShift: the lint tells the two apart', () => {
  assert.match(breachesOf(objects() as never, 'restricted-v2').join('\n'), /names a user, where the namespace gives one/);
});

test('every object is one that the oldest and the newest Kubernetes know, with no field they do not', () => {
  const all = text(KUBE, [SPLIT, 'reader.modelsClaim="models"', 'server.autoscaling.mode="on"', 'network.alsoTo=[{"to":[{"ipBlock":{"cidr":"10.1.0.0/16"}}]}]']) + text(KUBE, RESTORING);
  for (const version of [KUBERNETES.oldest, KUBERNETES.tried]) {
    const { status, stdout, stderr } = chart.kubeconform(all, version);
    assert.equal(status, 0, `${version}: ${stdout}${stderr}`);
    assert.match(stdout, /Invalid: 0, Errors: 0, Skipped: 0/);
  }
  const wrong = chart.kubeconform(all.replace('maxUnavailable: 0', 'maxUnavailabel: 0'), KUBERNETES.tried);
  assert.notEqual(wrong.status, 0, 'a misspelled field is noticed');
});

test('the server is told what it accepts in production, in each role, and the files are the ones it is told of', () => {
  const all = objects(KUBE, [SPLIT]);
  const files = one(all, 'ConfigMap', 'shop')['data'];
  for (const [component, role] of [['server', 'edge'], ['worker', 'worker']] as const) {
    const pod = one(all, 'Deployment', `shop-${component}`);
    const server = container(pod, 'server');
    const config = loadConfig(configFromEnv(environment(server)));
    checkConfig(config);
    checkRoutes(config, loadGatewayConfig(JSON.parse(files['model-routes.json']), { secretSchemes: config.secrets.schemes }));
    assert.deepEqual([config.role, config.environment, config.store.kind, config.server.readerSocket], [role, 'production', 'postgres', '/run/ameen-reader/reader.sock']);
    const { terminationGracePeriodSeconds, volumes } = pod['spec'].template.spec;
    assert.ok(terminationGracePeriodSeconds * 1000 >= config.server.shutdownGraceMs + 20_000 + 1000 * server['lifecycle'].preStop.sleep.seconds);
    const mounted = volumes.find(({ name }: Plain) => name === 'secrets').projected.sources.flatMap(({ secret }: Plain) => secret.items.map(({ path }: Plain) => path));
    assert.deepEqual(mounted, ['service-url', 'signing-key', 'wrapping-key', 'api-key-pepper', 'model-key']);
    assert.equal(config.keys.wrappingKeyRef, 'file:wrapping-key');
  }
  assert.deepEqual(parseOperatorSettings(files['settings.json'], ['env', 'file'], true).apiKeyPeppers, ['file:api-key-pepper']);
  assert.deepEqual(JSON.parse(files['pack-keys.json']), { keys: [] });
  assert.equal(container(one(objects(), 'Deployment', 'shop-server'), 'server')['env'].find(({ name }: Plain) => name === 'ROLE').value, 'all');
});

test('every pod asks for a name again after one second, five times: a lost question costs a customer one second and not five', () => {
  const kinds = [...objects(KUBE, [SPLIT]), ...objects(KUBE, RESTORING), ...objects(OPENSHIFT)].filter((object) => podOf(object as never));
  const seen = new Set(kinds.map((object) => podOf(object as never)?.['metadata'].labels['app.kubernetes.io/component']));
  for (const component of ['server', 'worker', 'migrate', 'backup', 'restore']) assert.ok(seen.has(component), `${component} is not among ${[...seen].join(', ')}`);
  for (const object of kinds) {
    // All of it: `single-request` and `single-request-reopen` helped nothing where it was measured (decision 0108).
    assert.deepEqual(podOf(object as never)?.['spec'].dnsConfig, { options: [{ name: 'timeout', value: '1' }, { name: 'attempts', value: '5' }] }, `${object['kind']}/${object['metadata'].name}`);
    assert.equal(podOf(object as never)?.['spec'].dnsPolicy, undefined, 'the servers of names are those of the cluster');
  }
});

test('the reader: started under the filter, as a sidecar, with a limit and no swap, no secret, no setting, no port and no probe that would run without the filter', () => {
  for (const files of [KUBE, OPENSHIFT]) {
    const { spec } = one(objects(files), 'Deployment', 'shop-server')['spec'].template;
    const [reader] = spec.initContainers;
    assert.deepEqual(reader.command, ['/usr/bin/setpriv', '--no-new-privs', '--seccomp-filter', '/usr/lib/ameen/no-network.bpf', '/nodejs/bin/node', 'tools/serve-reader.mjs']);
    assert.equal(reader.restartPolicy, 'Always');
    assert.deepEqual(reader.volumeMounts, [{ name: 'reader', mountPath: '/run/ameen-reader' }]);
    assert.deepEqual(reader.env.map(({ name }: Plain) => name), ['READER_SOCKET', 'READER_AT_ONCE', 'LOG_LEVEL']);
    assert.equal(reader.resources.requests.memory, reader.resources.limits.memory);
    for (const none of ['ports', 'livenessProbe', 'readinessProbe', 'startupProbe', 'lifecycle', 'envFrom']) assert.equal(reader[none], undefined, none);
    assert.ok(spec.containers[0].volumeMounts.some(({ name, readOnly }: Plain) => name === 'reader' && readOnly === true), 'the server can only look at the socket');
  }
  assert.equal(container(one(objects(), 'Deployment', 'shop-server'), 'reader')['securityContext'].runAsUser, 65533, 'another user than the server');
});

test('the other two decisions about the reader: nobody reads, or the server does because somebody said so', () => {
  const told = (mode: string) => {
    const pod = one(objects(KUBE, [`reader.mode="${mode}"`]), 'Deployment', 'shop-server');
    assert.equal(pod['spec'].template.spec.initContainers, undefined, mode);
    const { READER_SOCKET, READ_WITHOUT_WALLS } = environment(container(pod, 'server'));
    return [READER_SOCKET, READ_WITHOUT_WALLS];
  };
  assert.deepEqual(told('none'), ['/run/ameen-reader/reader.sock', undefined], 'a socket where nobody is: every document is refused');
  assert.deepEqual(told('accept-without-walls'), [undefined, 'accept']);
});

test('no Secret and no value of one is made; each pod is given only its own', () => {
  const all = objects();
  assert.deepEqual(all.filter(({ kind }) => kind === 'Secret'), []);
  const names = (object: Plain): string[] => (podOf(object as never) as Plain)['spec'].volumes.flatMap(({ projected }: Plain) => projected?.sources ?? []).map(({ secret }: Plain) => secret.name);
  assert.deepEqual(names(one(all, 'Job', 'shop-migrate')), ['ameen-database-owner']);
  assert.deepEqual(names(one(all, 'CronJob', 'shop-backup')), ['ameen-database-backup', 'ameen-backup']);
  // The signing key, the key the keys of the tenants are sealed under, and the pepper are three files of one Secret. The migration and the backup open no row, and have none of them.
  const given = (object: Plain): string[] => (podOf(object as never) as Plain)['spec'].volumes.flatMap(({ projected }: Plain) => projected?.sources ?? []).flatMap(({ secret }: Plain) => secret.items.map(({ path }: Plain) => `${secret.name}/${path}`));
  assert.deepEqual(given(one(all, 'Deployment', 'shop-server')), ['ameen-database/service-url', 'ameen-keys/signing-key', 'ameen-keys/wrapping-key', 'ameen-keys/api-key-pepper', 'ameen-model/model-key']);
  for (const other of [one(all, 'Job', 'shop-migrate'), one(all, 'CronJob', 'shop-backup')]) assert.ok(!given(other).some((file) => /wrapping-key|signing-key/.test(file)));
  for (const object of all) for (const { env = [], envFrom } of podOf(object as never) ? containersOf(podOf(object as never) as never) : []) assert.ok(envFrom === undefined && env.every(({ valueFrom }: Plain) => valueFrom === undefined), 'a secret in an environment');
});

test('the schema is brought up to date before the new pods, by the owner of the tables', () => {
  const job = one(objects(), 'Job', 'shop-migrate');
  assert.equal(job['metadata'].annotations['helm.sh/hook'], 'pre-install,pre-upgrade');
  assert.deepEqual(container(job, 'migrate')['args'], ['tools/migrate.mjs']);
  // This program takes a whole path only: a bare name would be looked for in its working directory.
  const { mountPath } = container(job, 'migrate')['volumeMounts'].find(({ name }: Plain) => name === 'secrets');
  assert.equal(environment(container(job, 'migrate'))['STORE_URL_REF'], `file:${mountPath}/owner-url`);
  assert.deepEqual(one(objects(), 'Deployment', 'shop-server')['spec'].strategy.rollingUpdate, { maxUnavailable: 0, maxSurge: 1 });
});

test('the network: nothing for any pod but what is named; the way out never leads to private addresses or to where clouds keep credentials', () => {
  const all = objects().filter(({ kind }) => kind === 'NetworkPolicy');
  const policy = (name: string): Plain => one(all, 'NetworkPolicy', `shop-${name}`)['spec'];
  const everyPod = { 'app.kubernetes.io/name': 'ameen', 'app.kubernetes.io/instance': 'shop' };
  assert.deepEqual(policy('nothing'), { podSelector: { matchLabels: everyPod }, policyTypes: ['Ingress', 'Egress'] });
  for (const object of objects()) {
    const pod = podOf(object as never) as Plain | undefined;
    if (pod) for (const [label, value] of Object.entries(everyPod)) assert.equal(pod['metadata'].labels[label], value, `${object['metadata'].name} is one of them`);
  }
  assert.deepEqual(policy('server')['ingress'], [{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'ingress' } } }], ports: [{ protocol: 'TCP', port: 'http' }] }]);
  assert.deepEqual(policy('database')['egress'][0], { to: [{ ipBlock: { cidr: '10.0.5.10/32' } }], ports: [{ protocol: 'TCP', port: 5432 }] });
  const [out, ...more] = policy('out')['egress'];
  assert.deepEqual([more, out.ports], [[], [{ protocol: 'TCP', port: 443 }]]);
  for (const kept of ['10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16']) assert.ok(out.to[0].ipBlock.except.includes(kept), kept);
  for (const kept of ['::/96', '64:ff9b::/96', 'fc00::/7', 'fe80::/10']) assert.ok(out.to[1].ipBlock.except.includes(kept), kept);
  assert.deepEqual(exceptsOutside(all), [], 'Kubernetes takes them');
  assert.deepEqual(policy('out')['podSelector'].matchExpressions[0].values, ['server', 'worker'], 'migration and backup have no way to the internet');
  assert.ok(!objects(KUBE, ['network.internet=false']).some(({ metadata }) => metadata.name === 'shop-out'));
});

test('no pod has a token of the cluster, and the account of the server none to give', () => {
  assert.equal(one(objects(), 'ServiceAccount', 'shop')['automountServiceAccountToken'], false);
  assert.ok(!objects().some(({ kind }) => /Role|Binding/.test(kind)));
});

test('the number of pods follows the load only where the cluster measures or the operator says so, and is then nobody else\'s to set', () => {
  const scaled = (set: readonly string[], apis: readonly string[] = []): readonly [boolean, unknown] => {
    const all = objects(KUBE, set, apis);
    return [all.some(({ kind }) => kind === 'HorizontalPodAutoscaler'), one(all, 'Deployment', 'shop-server')['spec'].replicas];
  };
  assert.deepEqual(scaled([]), [false, 2]);
  assert.deepEqual(scaled([], ['metrics.k8s.io/v1beta1']), [true, undefined]);
  assert.deepEqual(scaled(['server.autoscaling.mode="on"']), [true, undefined]);
  assert.deepEqual(scaled(['server.autoscaling.mode="off"'], ['metrics.k8s.io/v1beta1']), [false, 2]);
  const budgets = objects(KUBE, [SPLIT]).filter(({ kind }) => kind === 'PodDisruptionBudget');
  assert.deepEqual(budgets.map(({ spec }) => [spec.maxUnavailable, spec.selector.matchLabels['app.kubernetes.io/component']]), [[1, 'server'], [1, 'worker']]);
});

test('the way in: over TLS, each host, and only what customers and staff ask for; health is not among it', () => {
  const [ingress] = objects().filter(({ kind }) => kind === 'Ingress') as [Plain];
  assert.deepEqual(ingress['spec'].tls, [{ hosts: ['platform.example', 'chat.shop.example'], secretName: 'ameen-tls' }]);
  const paths = ['/v1', '/widget', '/widget.js', '/admin', '/openapi.json'];
  assert.deepEqual(ingress['spec'].rules.map(({ host, http }: Plain) => [host, http.paths.map(({ path }: Plain) => path)]), [['platform.example', paths], ['chat.shop.example', paths]]);
  const routes = objects(OPENSHIFT).filter(({ kind }) => kind === 'Route');
  assert.equal(new Set(routes.map(({ metadata }) => metadata.name)).size, 10);
  assert.deepEqual(routes.slice(0, 5).map(({ spec }) => spec.path), paths);
  // The router adds to what the caller says of its address, unless it is told to write it anew.
  for (const { metadata } of routes) assert.equal(metadata.annotations['haproxy.router.openshift.io/set-forwarded-headers'], 'replace');
  for (const { spec } of routes) assert.deepEqual([spec.tls, spec.to.name, spec.port.targetPort], [{ termination: 'edge', insecureEdgeTerminationPolicy: 'Redirect' }, 'shop', 'http']);
  assert.ok(!objects(OPENSHIFT).some(({ kind }) => kind === 'Ingress'));
  assert.deepEqual(objects(KUBE, ['expose.kind="tls-elsewhere"']).filter(({ kind }) => ['Ingress', 'Route'].includes(kind)), []);
});

test('the certificates of the operator are known to every program that speaks with others, and not needed by the reader', () => {
  const all = objects(KUBE, ['authority={"configMap":"own-authority","key":"bundle.pem"}']);
  for (const [kind, name, of] of [['Deployment', 'shop-server', 'server'], ['Job', 'shop-migrate', 'migrate'], ['CronJob', 'shop-backup', 'backup']] as const) {
    const object = one(all, kind, name);
    const program = container(object, of);
    assert.equal(environment(program)['NODE_EXTRA_CA_CERTS'], '/authority/ca.crt', name);
    assert.ok(program['volumeMounts'].some(({ mountPath, readOnly }: Plain) => mountPath === '/authority' && readOnly === true), name);
    assert.deepEqual((podOf(object as never) as Plain)['spec'].volumes.find((volume: Plain) => volume['name'] === 'authority').configMap, { name: 'own-authority', items: [{ key: 'bundle.pem', path: 'ca.crt' }] });
  }
  assert.ok(!('NODE_EXTRA_CA_CERTS' in environment(container(one(all, 'Deployment', 'shop-server'), 'reader'))));
});

test('a backup that cannot begin or end does not stand in the way of the next one, and the claim is the one the guide makes', () => {
  const { spec } = one(objects(), 'CronJob', 'shop-backup');
  assert.equal(spec.concurrencyPolicy, 'Forbid');
  assert.ok(spec.jobTemplate.spec.activeDeadlineSeconds > 0 && spec.jobTemplate.spec.activeDeadlineSeconds < 86_400);
  assert.deepEqual(spec.jobTemplate.spec.template.spec.volumes.find(({ name }: Plain) => name === 'backups').persistentVolumeClaim, { claimName: /kind: PersistentVolumeClaim\nmetadata: \{ name: (\S+) \}/.exec(STEPS.claim)?.[1] });
});

test('stopped: no pod that uses the database, no schema made, no backup of a database that is not there; and nobody scales it up', () => {
  const all = objects(KUBE, [...RESTORING, SPLIT, 'server.autoscaling.mode="on"']);
  for (const name of ['shop-server', 'shop-worker']) assert.equal(one(all, 'Deployment', name)['spec'].replicas, 0);
  assert.ok(!all.some(({ kind, metadata }) => kind === 'HorizontalPodAutoscaler' || metadata.name === 'shop-migrate'));
  assert.equal(one(all, 'CronJob', 'shop-backup')['spec'].suspend, true);
  assert.equal(one(objects(), 'CronJob', 'shop-backup')['spec'].suspend, false);
  assert.ok(!objects().some(({ metadata }) => /restore|backup-files/.test(metadata.name)));
});

test('a restore has the four secrets it needs, reads the file and cannot change it; the files are reached by a pod with no secret', () => {
  const all = objects(KUBE, RESTORING);
  const job = one(all, 'Job', 'shop-restore');
  assert.equal(job['metadata'].annotations['helm.sh/hook'], 'post-install,post-upgrade');
  assert.equal(job['spec'].backoffLimit, 0, 'a second try is a person\'s to begin');
  const program = container(job, 'restore');
  assert.deepEqual(program['args'], ['tools/restore.mjs', '/backups/ameen-20261228T072618144Z.backup']);
  const { STORE_URL_REF, OWNER_URL_REF, BACKUP_KEY_REF, SIGNING_KEY_REF, WRAPPING_KEY_REF } = environment(program);
  assert.deepEqual([STORE_URL_REF, OWNER_URL_REF, BACKUP_KEY_REF, SIGNING_KEY_REF, WRAPPING_KEY_REF], ['file:service-url', 'file:owner-url', 'file:backup-key', 'file:signing-key', 'file:wrapping-key']);
  // What it restores is sealed: it looks at it as the server will, with the key the keys of the tenants are sealed under.
  const given = job['spec'].template.spec.volumes.find(({ name }: Plain) => name === 'secrets').projected.sources.flatMap(({ secret }: Plain) => secret.items.map(({ path }: Plain) => path));
  assert.deepEqual(given, ['service-url', 'owner-url', 'backup-key', 'signing-key', 'wrapping-key']);
  assert.ok(program['volumeMounts'].find(({ name }: Plain) => name === 'backups').readOnly);
  const helper = one(all, 'Deployment', 'shop-backup-files')['spec'].template.spec;
  assert.deepEqual([helper.containers.length, helper.volumes], [1, [{ name: 'backups', persistentVolumeClaim: { claimName: 'ameen-backups' } }]]);
  assert.equal(helper.securityContext.runAsUser, podOf(one(all, 'CronJob', 'shop-backup') as never)?.['spec'].securityContext.runAsUser, 'the files are for one user alone');
});

test('a change of a setting brings new pods', () => {
  const hash = (set: readonly string[]): string => one(objects(KUBE, set), 'Deployment', 'shop-server')['spec'].template.metadata.annotations['ameen/config'];
  assert.notEqual(hash([]), hash(['settings.consoleHost="other.example"']));
});
