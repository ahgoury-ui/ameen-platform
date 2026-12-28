/**
 * The two ways in which GitHub brings a release somewhere (.github/workflows/deploy.yml). Both first check the
 * release with the commands of the guide, as any customer does.
 * Usage: node tools/release/deploy.mjs plan | cluster | gitops
 *   VERSION, GITHUB_REPOSITORY         which release
 *   VALUES, KUBECONFIG_TEXT            for cluster: the values of the operator, and the way to the cluster
 *   GITOPS_REPOSITORY, GITOPS_PATH     for gitops, with GH_TOKEN; GITOPS_BASE where the branch is not main
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { needed, root, run, whenStarted, wrong } from './common.mjs';
import { follow } from './guide.mjs';
import { propose } from './gitops.mjs';
import { ask, openDoors } from './plan.mjs';

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/;

/** The files of a release with its chart, fetched and checked. @param {string} folder */
function release(folder) {
  const { status, said } = follow(['download', 'check', 'chart'], { folder, version: needed('VERSION'), repository: needed('GITHUB_REPOSITORY') });
  if (status !== 0) wrong(`the commands of the guide refuse this release: ${said}`);
  console.log(said);
  return join(folder, `ameen-${needed('VERSION')}`);
}

/** The step "A new release" of the guide. With a front that one goes first: it refuses values that do not name it, and then nothing was changed. @param {boolean} front */
export function upgradeStep(front) {
  const guide = readFileSync(join(root, 'docs/guides/deploy.md'), 'utf8').replaceAll('\r\n', '\n');
  const [along, upgrade] = [/^leads=\$\(.*\) &&\nhelm upgrade ameen-front .* --set "front\.to=\$leads"$/m, /^helm upgrade "\$serves" .* --wait --timeout 10m$/m].map((step) => step.exec(guide)?.[0] ?? wrong('the guide has no step for a new release'));
  return front ? `${along}\n${upgrade}` : String(upgrade);
}

/**
 * The release that serves, from the Services the chart made in the cluster. A front leads to it, and without one
 * there is a single release. Nothing is brought while two colours are there: one of them waits, or is the way back.
 * @param {any} services as `kubectl get services --output json` says them @returns {{ serves: string, front: boolean }}
 */
export function servingOf(services) {
  /** @type {{ own: string, to: string }[]} */
  const found = services.items.flatMap((/** @type {any} */ { metadata, spec }) => (metadata.labels?.['app.kubernetes.io/name'] === 'ameen' ? [{ own: metadata.labels['app.kubernetes.io/instance'], to: spec.selector?.['app.kubernetes.io/instance'] }] : []));
  const [fronts, colours] = [found.filter(({ own, to }) => own !== to), found.filter(({ own, to }) => own === to)];
  if (fronts.length > 1 || (fronts[0] && fronts[0].own !== 'ameen-front') || colours.length !== 1 || (fronts[0] && fronts[0].to !== colours[0]?.own)) return wrong(`nothing was changed, because it is not one release that serves: ${found.map(({ own, to }) => (own === to ? own : `${own} leads to ${to}`)).join(', ') || 'there is none'}. The first installation, and a change of colours, are yours (docs/guides/deploy.md)`);
  return { serves: String(colours[0]?.own), front: fronts.length === 1 };
}

await whenStarted(import.meta, async () => {
  const [how] = process.argv.slice(2);
  if (!VERSION.test(needed('VERSION'))) wrong('VERSION is a version such as 1.2.3');
  if (how === 'plan') {
    const missing = needed('GITHUB_REF') === 'refs/heads/main' ? [] : ['that this is started on main'];
    const environment = await ask('environments/production');
    missing.push(...openDoors('production', environment, environment && await ask('environments/production/deployment-branch-policies'), 'branch'));
    if (missing.length > 0) wrong(`nothing is deployed. Missing:\n- ${missing.join('\n- ')}\nHow: docs/guides/deploy.md, "Letting GitHub deploy"`);
    return console.log('the environment production is guarded');
  }
  const folder = mkdtempSync(join(tmpdir(), 'ameen-deploy-'));
  try {
    if (how === 'cluster') {
      const [values, kubeconfig] = [needed('VALUES'), needed('KUBECONFIG_TEXT')];
      const at = release(folder);
      writeFileSync(join(at, 'values.yaml'), values, { mode: 0o600 });
      writeFileSync(join(folder, 'kubeconfig'), kubeconfig, { mode: 0o600 });
      const env = { ...process.env, KUBECONFIG_TEXT: '', KUBECONFIG: join(folder, 'kubeconfig') };
      const { serves, front } = servingOf(JSON.parse(run('kubectl', ['--namespace', 'ameen', 'get', 'services', '--output', 'json'], { env })));
      console.log(run('sh', ['-e', '-c', upgradeStep(front)], { cwd: at, env: { ...env, serves } }));
    } else if (how === 'gitops') {
      const [repository, path, base] = [needed('GITOPS_REPOSITORY'), needed('GITOPS_PATH'), process.env['GITOPS_BASE'] || 'main'];
      if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) wrong('GITOPS_REPOSITORY is <owner>/<repository>');
      console.log(propose({ repository, path, base, release: release(folder), version: needed('VERSION') }));
    } else wrong('plan, cluster or gitops');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
