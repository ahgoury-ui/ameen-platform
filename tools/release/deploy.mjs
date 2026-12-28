/**
 * The two ways in which GitHub brings a release somewhere (.github/workflows/deploy.yml). Both first check the
 * release with the commands of the guide, as any customer does.
 * Usage: node tools/release/deploy.mjs plan | cluster | gitops
 *   VERSION, GITHUB_REPOSITORY         which release
 *   VALUES, KUBECONFIG_TEXT            for cluster: the values of the operator, and the way to the cluster
 *   GITOPS_REPOSITORY, GITOPS_FILE     for gitops, with GH_TOKEN
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { needed, root, run, whenStarted, wrong } from './common.mjs';
import { follow } from './guide.mjs';
import { propose } from './gitops.mjs';
import { ask, openDoors } from './plan.mjs';

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/;

/** The files of a release, fetched and checked. @param {string} folder @param {boolean} withChart */
function release(folder, withChart) {
  const { status, said } = follow(['download', 'check', ...(withChart ? /** @type {const} */ (['chart']) : [])], { folder, version: needed('VERSION'), repository: needed('GITHUB_REPOSITORY') });
  if (status !== 0) wrong(`the commands of the guide refuse this release: ${said}`);
  console.log(said);
  return join(folder, `ameen-${needed('VERSION')}`);
}

/** The step "A new release" of the guide. */
export function upgradeStep(guide = readFileSync(join(root, 'docs/guides/deploy.md'), 'utf8')) {
  const found = [...guide.replaceAll('\r\n', '\n').matchAll(/^helm upgrade ameen deploy\/helm\/ameen --namespace ameen --values values\.yaml --set-file packKeys=pack-keys\.json --wait --timeout 10m$/gm)];
  return found[0]?.[0] ?? wrong('the guide has no step for a new release');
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
      const at = release(folder, true);
      writeFileSync(join(at, 'values.yaml'), values, { mode: 0o600 });
      writeFileSync(join(folder, 'kubeconfig'), kubeconfig, { mode: 0o600 });
      console.log(run('sh', ['-e', '-c', upgradeStep()], { cwd: at, env: { ...process.env, KUBECONFIG_TEXT: '', KUBECONFIG: join(folder, 'kubeconfig') } }));
    } else if (how === 'gitops') {
      const [repository, file] = [needed('GITOPS_REPOSITORY'), needed('GITOPS_FILE')];
      if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) wrong('GITOPS_REPOSITORY is <owner>/<repository>');
      const image = readFileSync(join(release(folder, false), 'IMAGE'), 'utf8').trim();
      console.log(propose({ repository, file, image, version: needed('VERSION') }));
    } else wrong('plan, cluster or gitops');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
