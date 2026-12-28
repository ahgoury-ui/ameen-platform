/**
 * Tests the modules for clouds with stand-ins for the providers: what they make, what they refuse, that a planted
 * breach is noticed, and that no secret is in a plan or a state (tools/clouds). No cloud is asked anything.
 * Usage: node tools/check-clouds.mjs [<cloud>…]; npm run check:clouds builds first
 *   TOFU                   the program OpenTofu; none is looked for. HELM as well, for the chart with the values of a module
 *   CLOUD_TOOLS=container  their images instead, with podman or docker
 *   REQUIRE_CLOUD_TOOLS=1  a machine without them fails, as in CI
 *   CLOUD_TESTS=elsewhere  another run has these tests, and this one tests nothing
 * Exit code 0: they passed. 1: something is wrong. 3: SKIP, nothing was tested, and why is said.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './lib/files.mjs';
import { SKIPPED } from './lib/find-browser.mjs';
import { CLOUDS, hasTofu } from './lib/tofu.mjs';

const required = process.env['REQUIRE_CLOUD_TOOLS'] === '1';
const elsewhere = process.env['CLOUD_TESTS'] === 'elsewhere' && !required;
const hasHelm = Boolean(process.env['HELM']) || process.env['CLOUD_TOOLS'] === 'container';
const only = process.argv.slice(2).filter((word) => CLOUDS.includes(word));
if (elsewhere || !hasTofu() || (required && !hasHelm)) {
  const why = elsewhere ? 'another run has these tests' : 'neither TOFU (with HELM) nor CLOUD_TOOLS=container is set';
  console.error(`${required ? 'FAIL' : 'SKIP'}  clouds: nothing was tested, because ${why}`);
  process.exitCode = required ? 1 : SKIPPED;
} else {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, ...(only.length > 0 ? { CLOUDS: only.join(' ') } : {}), ...(process.env['CLOUD_TOOLS'] === 'container' ? { CHART_TOOLS: 'container' } : {}) };
  // Set when this is itself started by a test; it would make the inner run report nothing.
  delete env['NODE_TEST_CONTEXT'];
  const files = readdirSync(join(repoRoot, 'tools/clouds')).filter((name) => name.endsWith('.clouds.ts')).map((name) => join('tools/clouds', name));
  if (files.length === 0) throw new Error('there are no such tests');
  // Each provider takes several hundred megabytes: one after the other.
  const { status, error } = spawnSync(process.execPath, ['--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--test', '--test-concurrency=1', '--test-reporter=spec', ...files], { cwd: repoRoot, env, stdio: 'inherit' });
  if (error) throw error;
  process.exitCode = status === 0 ? 0 : 1;
}
