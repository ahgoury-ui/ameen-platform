import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { makeTree, runTool, type ToolResult, type Tree } from './helpers.js';

const UNREACHABLE = 'http://127.0.0.1:1/';

/** A locked tree with one production and one development dependency; nothing is installed. */
const LOCKED: Tree = {
  'package.json': JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { shipped: '1.0.0' }, devDependencies: { tooling: '1.0.0' } }),
  'package-lock.json': JSON.stringify({
    name: 'x',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': { name: 'x', version: '1.0.0', dependencies: { shipped: '1.0.0' }, devDependencies: { tooling: '1.0.0' } },
      'node_modules/shipped': { version: '1.0.0' },
      'node_modules/tooling': { version: '1.0.0', dev: true },
    },
  }),
};

/** Audits a throwaway tree with its own npm cache, because npm caches advisories by id. */
function audit(t: TestContext, files: Tree, env: NodeJS.ProcessEnv = {}): Promise<ToolResult> {
  const root = makeTree(t, files);
  return runTool('run-audit.mjs', root, { npm_config_cache: join(root, '.npm-cache'), ...env });
}

/** A local registry that reports one advisory of the given severity, or answers with an error status. */
async function registry(t: TestContext, name: string, severity: string, status = 200): Promise<string> {
  const advisory = { id: 1, url: 'https://example.test/1', title: 'Test advisory', severity, vulnerable_versions: '*', cwe: [], cvss: { score: 0 } };
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(request.url?.endsWith('/advisories/bulk') ? status : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(status === 200 ? { [name]: [advisory] } : {}));
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

test('fails when a production dependency has a high vulnerability', async (t) => {
  const url = await registry(t, 'shipped', 'high');
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: url });
  assert.equal(code, 1, output);
  assert.match(output, /vulnerabilities found/);
  assert.match(output, /shipped/);
});

test('passes on a vulnerability below the threshold and says so', async (t) => {
  const url = await registry(t, 'shipped', 'low');
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: url });
  assert.equal(code, 0, output);
  assert.match(output, /1 low/);
});

test('does not audit development dependencies', async (t) => {
  const url = await registry(t, 'tooling', 'critical');
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: url });
  assert.equal(code, 0, output);
});

test('an unreachable registry is reported as skipped, not as passed', async (t) => {
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: UNREACHABLE });
  assert.equal(code, 0, output);
  assert.match(output, /skipped: offline/);
});

test('npm offline mode is reported as skipped rather than as no vulnerabilities', async (t) => {
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: UNREACHABLE, npm_config_offline: 'true' });
  assert.equal(code, 0, output);
  assert.match(output, /skipped: offline/);
});

test('an unreachable registry fails when the environment requires the audit', async (t) => {
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: UNREACHABLE, AUDIT_REQUIRE_ONLINE: '1' });
  assert.equal(code, 1, output);
});

test('a registry that answers with an error fails: that is not being offline', async (t) => {
  const url = await registry(t, 'shipped', 'high', 400);
  const { code, output } = await audit(t, LOCKED, { npm_config_registry: url });
  assert.equal(code, 1, output);
});

test('a missing lockfile fails', async (t) => {
  const { code, output } = await audit(t, { 'package.json': '{"name":"x","version":"1.0.0"}' });
  assert.equal(code, 1, output);
  assert.match(output, /lockfile/);
});
