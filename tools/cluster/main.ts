/**
 * Installs the chart on a cluster, as an operator does, and tries it: the end-to-end script, the
 * reader, the network, an update under traffic, a pod that is lost, a backup. On any cluster whose
 * nodes offer the ports of objects.ts on 127.0.0.1, as kind.yaml says; made for one that is thrown away.
 * Usage: npm run test:cluster -- --image <name:tag> --keys <public keys> --here <address> --nodes <network>
 *   --image  the image of the release, which the nodes have already
 *   --keys   the public half of the key its packs are signed with
 *   --here   where the pods find this machine
 *   --nodes  the network of the nodes, from which requests come in
 *   KUBECONFIG, KUBECTL, HELM  the cluster and the programs
 */
import assert from 'node:assert/strict';
import { copyFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { send } from '../lib/http-client.mjs';
import { runJourneys } from '../run-e2e.mjs';
import { pause } from '../tests/rolling-nodes.js';
import { ROOT } from '../tests/server-helpers.js';
import { follow } from './guide.js';
import { DATA, RELEASE, SPACE, apply, helm, inSpace, kubectl, kubectlLater, lookAround, nameOf, pods } from './kube.js';
import { TENANT, checkCancelled, startTraffic, type Traffic } from './load.js';
import { API_PORT, DATABASE_PORT, database, own, valuesOf } from './objects.js';
import { goLive, operatorOf } from './operator.js';
import { checkNetwork, checkReader, checkRules, checkWayOut } from './walls.js';
import { makeSecrets, openWorld } from './world.js';

const { values: { image = '', keys = '', here = '', nodes = '' } } = parseArgs({ options: { image: { type: 'string' }, keys: { type: 'string' }, here: { type: 'string' }, nodes: { type: 'string' } } });
if ([image, keys, here, nodes].includes('')) throw new Error('--image, --keys, --here and --nodes are needed');
const CUSTOMERS = 12;
const world = await openWorld(here);
const secrets = makeSecrets(`postgres.${DATA}.svc:5432`);
const sitePort = world.site.port;
const places = { api: { host: '127.0.0.1', port: API_PORT }, site: sitePort, outside: { url: world.site.url, ca: world.ca } };
const at = image.lastIndexOf(':');
const ports = [sitePort, world.model.port, Number(new URL(world.shop.url).port)];
const values = valuesOf({ image: [image.slice(0, at), image.slice(at + 1)], settings: world.settings, routes: world.routes, nodes, here, ports });
/** The directory of the operator, with what the guide asks for. JSON is YAML as well. */
const write = (name: string, text: string): void => writeFileSync(join(world.folder, name), text, { mode: 0o600 });
const change = (more: object): void => write('values.yaml', JSON.stringify({ ...values, ...more }));
const as = (step: Parameters<typeof follow>[0]): Promise<string> => follow(step, world.folder, image);
const token = (customer: string): string => world.site.signIn.token(TENANT, customer);

const operator = operatorOf(world, secrets.serviceAt(`127.0.0.1:${DATABASE_PORT}`));

/** Traffic before, while and after something happens to the pods. */
async function underTraffic(from: number, does: (traffic: Traffic) => Promise<void>): Promise<void> {
  const traffic = await startTraffic(CUSTOMERS, from, API_PORT, token);
  await pause(3000);
  const at = traffic.answered();
  try {
    await does(traffic);
    assert.ok(traffic.answered() - at >= 2 * CUSTOMERS, 'nobody talked meanwhile: this shows nothing');
    await pause(3000);
  } finally {
    const { sent, retries } = await traffic.end();
    console.log(`      ${sent} messages, every one answered, ${traffic.answered() - at} of them meanwhile or later; ${retries} tries were repeated`);
  }
}

const CHECKS: [name: string, run: () => Promise<void> | void][] = [
  ['by the steps of the guide the chart installs in a namespace that Kubernetes keeps restricted, after the schema was made by its owner', async () => {
    apply(database(secrets.postgres));
    for (const [name, text] of Object.entries(secrets.files)) write(name, text);
    copyFileSync(keys, join(world.folder, 'pack-keys.json'));
    symlinkSync(join(ROOT, 'deploy'), join(world.folder, 'deploy'));
    change({});
    await as('secrets');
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
    await underTraffic(0, async () => void (await as('upgrade')));
    const now = pods('server').map(nameOf);
    assert.ok(now.length === 2 && now.every((name) => !old.has(name)), `every pod is a new one: ${now.join(' ')}`);
  }],
  ['a pod that is deleted under traffic is replaced, and no request fails for good', async () => {
    await underTraffic(CUSTOMERS, async () => {
      const lost = nameOf(pods('server')[0]);
      await kubectlLater('delete', 'pod', lost, '--wait=true', '--timeout=180s');
      await kubectlLater('rollout', 'status', `deployment/${RELEASE}-server`, '--timeout=180s');
      assert.ok(!pods('server').map(nameOf).includes(lost));
    });
    await operator((server) => checkCancelled(server, world.shop, 2 * CUSTOMERS));
  }],
  ['a backup is made by the job of the chart', async () => {
    await as('backup');
    inSpace('wait', '--for=condition=Complete', 'job/backup-now', '--timeout=180s');
    assert.match(inSpace('logs', 'job/backup-now'), /holds everything/);
  }],
  ['one kind of pod becomes two: the edge serves, and the worker works; the way to the internet, which the chart has when nothing is said, is taken by Kubernetes and leads to no private address', async () => {
    change({ server: { split: true }, worker: { replicas: 1 }, network: { ...values['network'], internet: true } });
    await as('upgrade');
    const role = (component: string): string => pods(component).flatMap(({ spec }) => spec.containers[0].env).find(({ name }: { name: string }) => name === 'ROLE').value;
    assert.deepEqual([role('server'), role('worker')], ['edge', 'worker']);
    assert.equal((await send(places.api, `demo-shop.localhost:${API_PORT}`, '/v1/disclosure', { body: {} })).status, 200);
    console.log(`      the internet from the server: ${checkWayOut()}`);
  }],
  ['it goes when it is told to, and leaves nothing but the record of its last migration', async () => {
    await helm('uninstall', RELEASE, '--namespace', SPACE, '--wait', '--timeout', '4m');
    const left = inSpace('get', 'deployments,services,configmaps,networkpolicies,cronjobs,jobs,serviceaccounts', '--output', 'name', '--selector', `app.kubernetes.io/instance=${RELEASE}`).trim();
    assert.equal(left, `job.batch/${RELEASE}-migrate`);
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
