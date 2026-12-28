/**
 * Renders the Helm chart and tests what comes out of it: what it refuses, the walls of its pods under
 * the rules of OpenShift and Kubernetes, and that the server accepts what it is told (tools/chart).
 * Usage: node tools/check-chart.mjs, where everything is built; npm run check:chart builds first
 *   HELM, KUBECONFORM      the programs to use; none is looked for
 *   CHART_TOOLS=container  their images instead, with podman or docker: minutes in place of seconds
 *   REQUIRE_CHART_TOOLS=1  a machine without them fails, as in CI
 *   CHART_TESTS=elsewhere  another run has these tests, and this one tests nothing
 * Exit code 0: they passed. 1: something is wrong. 3: SKIP, nothing was tested, and why is said.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './lib/files.mjs';
import { SKIPPED } from './lib/find-browser.mjs';
import { hasChartTools } from './lib/helm.mjs';

const required = process.env['REQUIRE_CHART_TOOLS'] === '1';
const elsewhere = process.env['CHART_TESTS'] === 'elsewhere' && !required;
if (elsewhere || !hasChartTools()) {
  const why = elsewhere ? 'another run has these tests' : 'neither HELM and KUBECONFORM nor CHART_TOOLS=container is set';
  console.error(`${required ? 'FAIL' : 'SKIP'}  chart: nothing was tested, because ${why}`);
  process.exitCode = required ? 1 : SKIPPED;
} else {
  const env = { ...process.env };
  // Set when this is itself started by a test; it would make the inner run report nothing.
  delete env['NODE_TEST_CONTEXT'];
  const files = readdirSync(join(repoRoot, 'tools/chart')).filter((name) => name.endsWith('.chart.ts')).map((name) => join('tools/chart', name));
  if (files.length === 0) throw new Error('there are no such tests');
  const { status, error } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--test', `--test-concurrency=${process.env['CHART_TOOLS'] === 'container' ? 1 : 2}`, '--test-reporter=spec', ...files], { cwd: repoRoot, env, stdio: 'inherit' });
  if (error) throw error;
  process.exitCode = status === 0 ? 0 : 1;
}
