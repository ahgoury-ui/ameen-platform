/**
 * Installs the chart on a cluster, as an operator does, and tries it: the end-to-end script, the
 * reader, the network, an update under traffic, a pod that is lost, a backup. On any cluster whose
 * nodes offer the ports of objects.ts on 127.0.0.1, as kind.yaml says; made for one that is thrown away.
 * Usage: npm run test:cluster -- --image <name:tag> --keys <public keys> --here <address> --nodes <network> --next <name:tag> --removes <name:tag>
 *   --image  the image of the release, which the nodes have already
 *   --keys   the public half of the key its packs are signed with
 *   --here   where the pods find this machine
 *   --nodes  the network of the nodes, from which requests come in
 *   --next, --removes  the image of tools/cluster/next with the migrations of `adds` and of `removes`
 *   KUBECONFIG, KUBECTL, HELM  the cluster and the programs
 */
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { send } from '../lib/http-client.mjs';
import { runJourneys } from '../run-e2e.mjs';
import { pause } from '../tests/rolling-nodes.js';
import { ROOT } from '../tests/server-helpers.js';
import { colourChecks } from './colours.js';
import { STEPS, follow } from './guide.js';
import { DATA, NODE, RELEASE, SPACE, apply, helm, inSpace, kubectl, kubectlLater, lookAround, nameOf, pods } from './kube.js';
import { TENANT, checkCancelled, startTraffic, type Traffic } from './load.js';
import { API_PORT, DATABASE_PORT, FRONT_PORT, database, own, valuesOf } from './objects.js';
import { goLive, operatorOf } from './operator.js';
import { checkNetwork, checkReader, checkRules, checkWayOut } from './walls.js';
import { makeSecrets, openWorld } from './world.js';

const { values: { image = '', keys = '', here = '', nodes = '', next = '', removes = '' } } = parseArgs({ options: { image: { type: 'string' }, keys: { type: 'string' }, here: { type: 'string' }, nodes: { type: 'string' }, next: { type: 'string' }, removes: { type: 'string' } } });
if ([image, keys, here, nodes, next, removes].includes('')) throw new Error('--image, --keys, --here, --nodes, --next and --removes are needed');
const CUSTOMERS = 12;
const world = await openWorld(here);
const secrets = makeSecrets(`postgres.${DATA}.svc:5432`);
const sitePort = world.site.port;
const places = { api: { host: '127.0.0.1', port: API_PORT }, site: sitePort, outside: { url: world.site.url, ca: world.ca } };
const named = (name: string): [string, string] => [name.slice(0, name.lastIndexOf(':')), name.slice(name.lastIndexOf(':') + 1)];
const ports = [sitePort, world.model.port, Number(new URL(world.shop.url).port)];
const values = valuesOf({ image: named(image), settings: world.settings, routes: world.routes, nodes, here, ports });
/** The directory of the operator, with what the guide asks for. JSON is YAML as well. */
const write = (name: string, text: string): void => writeFileSync(join(world.folder, name), text, { mode: 0o600 });
const change = (more: object): void => write('values.yaml', JSON.stringify({ ...values, ...more }));
const as = (step: Parameters<typeof follow>[0], changes: Parameters<typeof follow>[3] = []): Promise<string> => follow(step, world.folder, image, changes);
const token = (customer: string): string => world.site.signIn.token(TENANT, customer);

const operator = operatorOf(world, secrets.serviceAt(`127.0.0.1:${DATABASE_PORT}`));

interface Cost {
  readonly longest: number;
  readonly retries: number;
}

/** Traffic before, while and after something happens to the pods. */
async function underTraffic(from: number, does: (traffic: Traffic) => Promise<void>, port = API_PORT): Promise<Cost> {
  const traffic = await startTraffic(CUSTOMERS, from, port, token);
  await pause(3000);
  const at = traffic.answered();
  let cost: Cost = { longest: 0, retries: 0 };
  try {
    await does(traffic);
    assert.ok(traffic.answered() - at >= 2 * CUSTOMERS, 'nobody talked meanwhile: this shows nothing');
    await pause(3000);
  } finally {
    const { sent, longest, retries } = await traffic.end();
    cost = { longest, retries };
    console.log(`      ${sent} messages, every one answered, ${traffic.answered() - at} of them meanwhile or later; ${retries} tries were repeated; the longest wait for an answer was ${longest} ms`);
  }
  return cost;
}
/** How long a customer may wait for one answer while pods come and go. An update that stops the old pods first takes longer: a check below shows it. */
const WAIT_MS = 5000;
/** The first run on a cluster repeated none of 395. A few are left to a slow machine; more mean that requests went to a pod that was gone. */
const TRIES = 3;
const nobodyWaits = ({ longest, retries }: Cost): void => assert.ok(longest <= WAIT_MS && retries <= TRIES, `a customer waited ${longest} ms for an answer, and ${retries} tries were repeated`);
/** The chart with other words in one of its files, beside the values. */
function changedChart(name: string, changes: readonly (readonly [string, string])[]): readonly [string, string] {
  cpSync(join(ROOT, 'deploy/helm/ameen'), join(world.folder, name), { recursive: true });
  const file = join(world.folder, name, 'templates/_server.tpl');
  const text = readFileSync(file, 'utf8');
  for (const [from] of changes) assert.equal(text.split(from).length, 2, from);
  writeFileSync(file, changes.reduce((words, [from, to]) => words.replace(from, to), text));
  return ['deploy/helm/ameen ', `./${name} `];
}

/** The values while the last checks run: the pods that serve and the one that works are two kinds. */
const SPLIT = { server: { split: true }, worker: { replicas: 1 }, network: { ...values['network'], internet: true } };
let talked = 4;
const colours = colourChecks({
  image, next, removes, operator, customers: CUSTOMERS,
  as: (step, changes) => as(step, changes),
  // An autoscaler needs no measuring to keep the least number of pods; nothing here lets it go above that.
  take: (name, most = 4) => change({ ...SPLIT, server: { split: true, autoscaling: { mode: 'on', max: most } }, logLevel: 'info', front: { name: `${RELEASE}-front` }, image: { name: named(name)[0], acceptTag: named(name)[1] } }),
  talking: async (does) => nobodyWaits(await underTraffic(CUSTOMERS * talked++, does, FRONT_PORT)),
});

const CHECKS: [name: string, run: () => Promise<void> | void][] = [
  ['by the steps of the guide the chart installs in a namespace that Kubernetes keeps restricted, after the schema was made by its owner', async () => {
    apply(database(secrets.postgres));
    for (const [name, text] of Object.entries(secrets.files)) write(name, text);
    copyFileSync(keys, join(world.folder, 'pack-keys.json'));
    symlinkSync(join(ROOT, 'deploy'), join(world.folder, 'deploy'));
    change({});
    await as('keys');
    await as('secrets');
    await as('claim');
    apply(own(world.ca));
    kubectl(['--namespace', DATA, 'rollout', 'status', 'deployment/postgres', '--timeout=300s']);
    console.log((await as('install')).replace(/^/gm, '      '));
    assert.equal(inSpace('get', `job/${RELEASE}-migrate`, '--output', 'jsonpath={.status.succeeded}'), '1');
    checkRules();
  }],
  ['the reader has no way out of the pod whose network it shares, and reads for the server', () => checkReader(here, sitePort)],
  ['the network policies hold: the server reaches what is named and nothing else, and no stranger reaches it', () => checkNetwork(image, here, sitePort)],
  ['the end-to-end script: conversations with a confirmed action, a document read by the closed reader, the console with its sign-in', async () => {
    await operator(async ({ modules }) => world.site.seed({ modules, address: places.api }));
    const asked = world.model.asked();
    for (const line of await runJourneys(places)) console.log(`      ${line}`);
    assert.ok(world.model.asked() > asked, 'the model outside was asked');
    const page = await send(places.api, `demo-shop.localhost:${API_PORT}`, '/admin');
    assert.equal(page.status, 200);
  }],
  ['an update under traffic loses no turn and no question that waits', async () => {
    await goLive(operator, world);
    const old = new Set(pods('server').map(nameOf));
    change({ logLevel: 'warn' });
    nobodyWaits(await underTraffic(0, async () => void (await as('upgrade'))));
    const now = pods('server').map(nameOf);
    assert.ok(now.length === 2 && now.every((name) => !old.has(name)), `every pod is a new one: ${now.join(' ')}`);
  }],
  ['a pod that is deleted under traffic is replaced, and no request fails for good', async () => {
    const cost = await underTraffic(CUSTOMERS, async () => {
      const lost = nameOf(pods('server')[0]);
      await kubectlLater('delete', 'pod', lost, '--wait=true', '--timeout=180s');
      await kubectlLater('rollout', 'status', `deployment/${RELEASE}-server`, '--timeout=180s');
      assert.ok(!pods('server').map(nameOf).includes(lost));
    });
    nobodyWaits(cost);
    await operator((server) => checkCancelled(server, world.shop, 2 * CUSTOMERS));
  }],
  ['what the two checks before would notice: an update that stops the old pods first makes customers wait', async () => {
    change({ logLevel: 'info' });
    const broken = changedChart('broken', [['{ type: RollingUpdate, rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }', '{ type: Recreate }'], ['lifecycle: { preStop: { sleep: { seconds: 8 } } }', '']]);
    const { longest } = await underTraffic(2 * CUSTOMERS, async () => void (await as('upgrade', [broken])));
    assert.ok(longest > WAIT_MS, `the longest wait was ${longest} ms: the bound notices nothing`);
    // Back to the chart as it is. The pods that go now have no pause before their stop: what that costs is printed.
    change({ logLevel: 'warn' });
    await underTraffic(3 * CUSTOMERS, async () => void (await as('upgrade')));
  }],
  ['a backup is made by the job of the chart', async () => {
    await as('backup');
    inSpace('wait', '--for=condition=Complete', 'job/backup-now', '--timeout=180s');
    assert.match(inSpace('logs', 'job/backup-now'), /holds everything/);
  }],
  ['the backup is carried out and in again, and restored into a new database, by the steps of the guide', async () => {
    const file = (await as('carryOut')).trim().split('\n').at(-1) ?? '';
    assert.match(file, /^ameen-\d{8}T\d{9}Z\.backup$/);
    // As a cluster that scales by load would have: another than Helm says how many pods there are.
    await kubectlLater('scale', `deployment/${RELEASE}-server`, '--replicas=3');
    await as('stop');
    assert.deepEqual(pods('server'), []);
    assert.equal(inSpace('get', `cronjob/${RELEASE}-backup`, '--output', 'jsonpath={.spec.suspend}'), 'true');
    inSpace('exec', `deployment/${RELEASE}-backup-files`, '--', NODE, '-e', 'require("node:fs").rmSync(process.argv[1])', `/backups/${file}`);
    await as('carryIn', [['<file>', file]]);
    kubectl(['--namespace', DATA, 'exec', '--stdin', 'deployment/postgres', '--', 'psql', '--username', 'postgres', '--set', 'ON_ERROR_STOP=1'], STEPS.database);
    const said = await as('restore', [['<file>', file]]);
    assert.match(said, /restore: everything up to \S+ is back/);
    console.log(said.split('\n').filter((line) => line.includes('is back')).map((line) => `      ${line}`).join('\n'));
    await as('upgrade');
    assert.equal(pods('server').length, 2);
    await operator((server) => checkCancelled(server, world.shop, 4 * CUSTOMERS));
    assert.equal((await send(places.api, `demo-shop.localhost:${API_PORT}`, '/v1/disclosure', { body: {} })).status, 200);
  }],
  ['one kind of pod becomes two: the edge serves, and the worker works; the way to the internet, which the chart has when nothing is said, is taken by Kubernetes and leads to no private address', async () => {
    change(SPLIT);
    await as('upgrade');
    const role = (component: string): string => pods(component).flatMap(({ spec }) => spec.containers[0].env).find(({ name }: { name: string }) => name === 'ROLE').value;
    assert.deepEqual([role('server'), role('worker')], ['edge', 'worker']);
    assert.equal((await send(places.api, `demo-shop.localhost:${API_PORT}`, '/v1/disclosure', { body: {} })).status, 200);
    console.log(`      the internet from the server: ${checkWayOut()}`);
  }],
  ...colours,
  ['each order was cancelled once, whichever colour did it, and the ledger both wrote holds', () => operator((server) => checkCancelled(server, world.shop, talked * CUSTOMERS))],
  ['they go when they are told to, and leave nothing but the records of their last migration and restore', async () => {
    // The first colour went before.
    for (const release of [`${RELEASE}-front`, `${RELEASE}-green`]) await helm('uninstall', release, '--namespace', SPACE, '--wait', '--timeout', '4m');
    const left = inSpace('get', 'deployments,services,configmaps,networkpolicies,cronjobs,jobs,serviceaccounts', '--output', 'name', '--selector', 'app.kubernetes.io/name=ameen').trim();
    assert.deepEqual(left.split('\n').sort(), [`job.batch/${RELEASE}-green-migrate`, `job.batch/${RELEASE}-migrate`, `job.batch/${RELEASE}-restore`]);
  }],
];

let failed = false;
try {
  for (const [name, check] of CHECKS) {
    const began = performance.now();
    await check();
    console.log(`PASS  ${name} (${Math.round((performance.now() - began) / 1000)} s)`);
  }
} catch (error) {
  failed = true;
  console.error(`FAIL  ${error instanceof Error ? error.stack : String(error)}\n${lookAround()}`);
} finally {
  world.close();
}
console.log(`test:cluster: ${failed ? 'failed' : `all ${CHECKS.length} hold`}`);
// The site has no end of its own.
process.exit(failed ? 1 : 0);
