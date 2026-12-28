/** Where the chart cannot be rendered, that is said and is no success, and where it must be it is a failure. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { IMAGES, KUBERNETES, SCHEMAS } from '../lib/helm.mjs';
import { ROOT } from './server-helpers.js';

const run = (env: Record<string, string>): { readonly status: number | null; readonly said: string } => {
  const kept = Object.fromEntries(['SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'PATH'].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name] as string]])));
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, 'tools/check-chart.mjs')], { encoding: 'utf8', env: { ...kept, ...env } });
  return { status, said: `${stdout}${stderr}` };
};

test('without Helm nothing is tested, which is said and has an exit code of its own', () => {
  for (const env of [{}, { HELM: 'helm' }]) {
    const { status, said } = run(env as Record<string, string>);
    assert.equal(status, 3, said);
    assert.match(said, /^SKIP {2}chart: nothing was tested, because neither HELM and KUBECONFORM/m);
  }
  assert.match(run({ CHART_TESTS: 'elsewhere' }).said, /because another run has these tests/);
  const required = run({ REQUIRE_CHART_TOOLS: '1', CHART_TESTS: 'elsewhere' });
  assert.equal(required.status, 1, required.said);
  assert.match(required.said, /^FAIL {2}chart: nothing was tested/m);
});

test('GitHub has the same versions, each with a checksum, must render the chart, and runs the cluster', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/verify.yml'), 'utf8');
  const [job = ''] = workflow.slice(workflow.indexOf('\n  cluster:\n') + 1).split(/\n(?= {2}\w+:\n)/);
  assert.doesNotMatch(job, /^\s+(- )?(if|continue-on-error):/m, 'it always runs, and its failure is one');
  assert.doesNotMatch(job, /\|\| true/);
  assert.ok(job.includes(`helm-v${/:([\d.]+)@/.exec(IMAGES.helm)?.[1]}-linux-amd64.tar.gz`) && job.includes(`kubeconform/releases/download/${/:(v[\d.]+)@/.exec(IMAGES.kubeconform)?.[1]}/`));
  assert.equal([...job.matchAll(/^ +fetch \S+ https:\/\/\S+ [0-9a-f]{64}$/gm)].length, 4);
  assert.match(job, new RegExp(`kindest/node:v${KUBERNETES.tried.replaceAll('.', '\\.')}@sha256:[0-9a-f]{64}`));
  // One by one from their site they were refused, and a release stood still.
  assert.ok(job.includes(` https://github.com/${SCHEMAS.repository}.git ${SCHEMAS.commit}\n`) && job.includes(`--no-cone v${KUBERNETES.oldest}-standalone-strict/ v${KUBERNETES.tried}-standalone-strict/\n`));
  assert.match(job, /CHART_SCHEMAS: \/opt\/cluster\/schemas\n/);
  assert.match(job, /run: npm run check:chart\n +env:\n +REQUIRE_CHART_TOOLS: "1"/);
  assert.match(job, /npm run test:cluster -- /);
});
