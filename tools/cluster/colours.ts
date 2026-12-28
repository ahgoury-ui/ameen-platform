/** Blue and green: two releases on one database and one word that says which of them serves, by the steps of the guide and under traffic. */
import assert from 'node:assert/strict';
import { tenantScope } from '@ameen/kernel';
import { KNOWLEDGE_QUEUE } from '@ameen/knowledge';
import { send } from '../lib/http-client.mjs';
import { pause } from '../tests/rolling-nodes.js';
import type { follow } from './guide.js';
import { DATA, RELEASE, apply, inSpace, kubectl, kubectlLater, pods, tryKubectl } from './kube.js';
import { TENANT, type Traffic } from './load.js';
import { FRONT_PORT, wayToFront } from './objects.js';
import type { Operator } from './operator.js';

const GREEN = `${RELEASE}-green`;
/** The switch of the guide with its two names the other way round. */
const BACK = [['  from=ameen\n  to=ameen-green\n', '  from=ameen-green\n  to=ameen\n']] as const;
/** Long enough for each customer to say something to the colour that serves now. */
const STAY_MS = 5000;

export interface Colours {
  readonly image: string;
  /** Two releases that are still to come: one adds to the schema, and one removes from it as well. */
  readonly next: string;
  readonly removes: string;
  readonly as: (step: Parameters<typeof follow>[0], changes?: Parameters<typeof follow>[3]) => Promise<string>;
  /** Writes the values of the operator anew: from here on they name this image, and the most pods the autoscaler may make. */
  readonly take: (image: string, most?: number) => void;
  /** Customers who talk by the front meanwhile, and who do not wait. */
  readonly talking: (does: (traffic: Traffic) => Promise<void>) => Promise<void>;
  readonly operator: Operator;
  readonly customers: number;
}

const ask = (sql: string): string => kubectl(['--namespace', DATA, 'exec', 'deployment/postgres', '--', 'psql', '--username', 'postgres', '--dbname', 'ameen', '--tuples-only', '--no-align', '--set', 'ON_ERROR_STOP=1', '--command', sql]).trim();
const has = (what: string): boolean => tryKubectl(['--namespace', 'ameen', 'get', what]).status === 0;
const migrations = (): string[] => ask('SELECT version FROM ameen.schema_migrations ORDER BY version').split('\n');
const roles = (release: string): string[] => ['server', 'worker'].flatMap((component) => pods(component, release)).map(({ spec }) => spec.containers[0].env.find(({ name }: { name: string }) => name === 'ROLE').value as string).sort();

/** The names of the releases whose pods the front leads to now, as the cluster itself says it. */
function serving(): string[] {
  const { items } = JSON.parse(inSpace('get', 'endpointslices', '--output', 'json', '--selector', `kubernetes.io/service-name=${RELEASE}-front`)) as { items: { endpoints: { targetRef: { name: string } }[] | null }[] };
  const names = items.flatMap(({ endpoints }) => endpoints ?? []).map(({ targetRef }) => targetRef.name);
  return [...new Set(names.map((name) => (name.startsWith(`${GREEN}-server-`) ? GREEN : RELEASE)))];
}
async function leadsTo(release: string): Promise<void> {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await pause(200)) if (serving().join() === release) return;
  assert.fail(`the front leads to ${serving().join(' and ') || 'nothing'}, and not to ${release}`);
}

/** The release of each node that was ever seen. The names are in what each of them writes, which is gone with its pod: also those on their way out are asked. */
const seen = new Map<string, string>();
function meetNodes(): void {
  for (const release of [RELEASE, GREEN]) for (const name of podsLeft(release)) {
    const { stdout } = tryKubectl(['--namespace', 'ameen', 'logs', name, '--container', 'server']);
    for (const [, node = ''] of stdout.matchAll(/"node":"(node_\w+)"/g)) seen.set(node, release);
  }
}
/** The pods of a release that serve or work, those on their way out as well: they work until they are told to stop. */
const podsLeft = (release: string): string[] => inSpace('get', 'pods', '--output', 'name', '--selector', `app.kubernetes.io/instance=${release},app.kubernetes.io/component in (server,worker)`).split('\n').filter((name) => name !== '');

/** The release whose node did a job. */
async function whoDoes({ operator }: Colours): Promise<string> {
  meetNodes();
  const id = await operator(({ modules }) => modules.store.storage.jobs.enqueue(tenantScope(TENANT), { queue: KNOWLEDGE_QUEUE, payload: { task: 'fetch', source: 'nothing-of-this-name' }, maxAttempts: 3 }));
  let row: string[] = [];
  for (const deadline = Date.now() + 60_000; Date.now() < deadline && row[0] !== 'done'; await pause(500)) row = ask(`SELECT status, leased_by FROM ameen.jobs WHERE id = '${id}'`).split('|');
  assert.equal(row[0], 'done', `the job is ${row.join(' ')}`);
  const by = seen.get(String(row[1]));
  assert.ok(by, `the job was done by ${row[1]}, which is no node of ${[...seen].map(([node, release]) => `${node} (${release})`).join(', ')}`);
  return by;
}

type Checks = [name: string, run: () => Promise<void>][];

const sideBySide = (its: Colours): Checks => [
  ['blue and green: the front, once brought in, leads to the release that serves', async () => {
    its.take(its.image);
    await its.as('front');
    apply(wayToFront(its.image));
    kubectl(['--namespace', DATA, 'rollout', 'status', 'deployment/way-to-front', '--timeout=180s']);
    await leadsTo(RELEASE);
    assert.equal((await send({ host: '127.0.0.1', port: FRONT_PORT }, `demo-shop.localhost:${FRONT_PORT}`, '/v1/disclosure', { body: {} })).status, 200);
  }],
  ['a new release whose migration would remove something does not come beside the one that serves, and nothing of it is applied', async () => {
    const before = migrations();
    its.take(its.removes);
    await assert.rejects(its.as('beside'));
    assert.match(inSpace('logs', `job/${GREEN}-migrate`), /9002_removes would remove what the release that serves may still use; nothing was applied/);
    assert.deepEqual(migrations(), before);
    assert.ok(!has(`deployment/${GREEN}-server`), 'no pod of it was started');
    inSpace('get', `deployment/${RELEASE}-server`);
    await its.as('remove');
  }],
  ['the new release comes beside the old one, everybody is sent there, back, and there again, under traffic: nobody waits, and no turn and no open question is lost', async () => {
    its.take(its.next);
    const blue = pods('server').map(({ metadata }) => metadata.name as string).sort();
    await its.talking(async (traffic) => {
      await its.as('beside');
      await leadsTo(RELEASE);
      assert.match(await its.as('look', [['<host of a tenant>', 'demo-shop.localhost']]), /^\{.+\}\s*$/m, 'it can be looked at before anybody is sent there');
      assert.equal(migrations().at(-1), '9001_adds');
      assert.deepEqual(roles(GREEN), ['edge', 'edge'], 'the one that waits has no worker, and as many pods as the values say, though no autoscaler looks after it');
      assert.ok(!has(`cronjob/${GREEN}-backup`) && has(`cronjob/${RELEASE}-backup`), 'one backup each night');
      assert.equal(await whoDoes(its), RELEASE);
      for (const [release, changes] of [[GREEN, []], [RELEASE, BACK], [GREEN, []]] as const) {
        const [began, answered] = [performance.now(), traffic.answered()];
        await its.as('swap', changes);
        await leadsTo(release);
        console.log(`      everybody is at ${release} after ${Math.round(performance.now() - began)} ms`);
        await pause(STAY_MS);
        assert.ok(traffic.answered() - answered >= its.customers, `nobody talked to ${release}`);
      }
    });
    assert.deepEqual(pods('server').map(({ metadata }) => metadata.name as string).sort(), blue, 'no pod of the old one was started for the way back');
  }],
];

const backAndOn = (its: Colours): Checks => [
  ['where the one that was left has fewer pods, the way back gives it what is missing first; and in a hurry one command leads there at once', async () => {
    await kubectlLater('scale', `deployment/${RELEASE}-server`, '--replicas=1');
    await kubectlLater('rollout', 'status', `deployment/${RELEASE}-server`, '--timeout=120s');
    await its.as('swap', BACK);
    await leadsTo(RELEASE);
    assert.equal(pods('server').length, 2);
    await its.as('swap');
    await leadsTo(GREEN);
    await its.as('back');
    await leadsTo(RELEASE);
    await its.as('swap');
    await leadsTo(GREEN);
  }],
  ['in the directory of the old release the last step refuses, and removes nothing', async () => {
    const before = pods('server', GREEN).map(({ metadata }) => metadata.name as string).sort();
    // After a way back it refuses as well: it would remove the one that serves.
    await its.as('back');
    await assert.rejects(its.as('stay'), /everybody is at ameen and not at ameen-green: nothing was changed/);
    await its.as('swap');
    await assert.rejects(its.as('remove'), /everybody is at ameen-green: nothing was removed/);
    its.take(its.image);
    await assert.rejects(its.as('stay'), /sameRelease: \S+ runs, and this would bring /);
    its.take(its.next);
    assert.deepEqual(pods('server', GREEN).map(({ metadata }) => metadata.name as string).sort(), before);
    assert.ok(has(`deployment/${RELEASE}-server`) && pods('server').length === 2);
  }],
  ['the new one takes the jobs and the backups, and the old one goes, under traffic', async () => {
    await its.talking(async () => void (await its.as('stay')));
    assert.ok(!has(`deployment/${RELEASE}-server`) && !has(`cronjob/${RELEASE}-backup`) && has(`cronjob/${GREEN}-backup`));
    assert.deepEqual(roles(GREEN), ['edge', 'edge', 'worker']);
    // `helm uninstall --wait` waits for the Deployments and not for their pods. One that goes works on for the eight
    // seconds before its SIGTERM, and may still take a job: that is right, and nobody waits for it.
    for (const deadline = Date.now() + 120_000; podsLeft(RELEASE).length > 0; await pause(500)) assert.ok(Date.now() < deadline, `${podsLeft(RELEASE).join()} did not go`);
    assert.equal(await whoDoes(its), GREEN);
    assert.equal((await its.as('whoServes', [["instance}')\n", "instance}')\necho \"$serves\"\n"]])).trim(), GREEN);
  }],
  ['an upgrade keeps the number of pods that the autoscaler chose, and the front brings a change of the values along', async () => {
    const wanted = (): unknown => JSON.parse(inSpace('get', `deployment/${GREEN}-server`, '--output', 'json')).spec.replicas;
    // By the way an autoscaler takes, and as it would under load.
    await kubectlLater('scale', `deployment/${GREEN}-server`, '--replicas=3');
    await kubectlLater('rollout', 'status', `deployment/${GREEN}-server`, '--timeout=120s');
    its.take(its.next, 5);
    await its.as('along');
    await leadsTo(GREEN);
    const { spec } = JSON.parse(inSpace('get', `horizontalpodautoscaler/${RELEASE}-front-server`, '--output', 'json'));
    assert.deepEqual([spec.scaleTargetRef.name, spec.minReplicas, spec.maxReplicas], [`${GREEN}-server`, 2, 5]);
    for (const _ of [1, 2]) {
      await its.as('upgrade', [['"$serves"', GREEN]]);
      assert.equal(wanted(), 3);
    }
  }],
];

export const colourChecks = (its: Colours): Checks => [...sideBySide(its), ...backAndOn(its)];
