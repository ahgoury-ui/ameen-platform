/**
 * Runs a command against a throwaway PostgreSQL with pgvector, started with podman or docker.
 * Without arguments the command is the PostgreSQL test files: those of the store, and the rolling restart of the server.
 * Usage: node tools/test-postgres.mjs [<command> <args...>], for example: node tools/verify.mjs
 */
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { listFiles, repoRoot } from './lib/files.mjs';

const pg = await import('pg').then((module) => module.default, () => {
  console.error('test:postgres: the optional package "pg" is not installed; run npm ci');
  process.exit(1);
});

const IMAGE = 'docker.io/pgvector/pgvector:pg17';
const READY_WITHIN_MS = 5 * 60_000;
const PASSWORD = 'local-test-only';

/** @param {string} engine @param {string[]} args */
const run = (engine, args) => spawnSync(engine, args, { encoding: 'utf8' });

function findEngine() {
  const engine = ['podman', 'docker'].find((name) => run(name, ['info']).status === 0);
  if (!engine) throw new Error('neither podman nor docker answers. Start one (for podman on Windows: podman machine start), or set TEST_POSTGRES_URL and run npm run verify');
  return engine;
}

/** @returns {Promise<number>} a port nobody listens on */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

/** @param {string} url */
async function untilReady(url) {
  // The image starts a temporary server first; only the final one listens on TCP.
  // On a slow disk creating the first database takes minutes.
  for (const deadline = Date.now() + READY_WITHIN_MS; Date.now() < deadline; ) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch {
      await client.end().catch(() => undefined);
      await sleep(500);
    }
  }
  throw new Error(`PostgreSQL did not become ready in ${READY_WITHIN_MS / 60_000} minutes`);
}

/** @returns {string[]} */
function defaultCommand() {
  const files = [...listFiles(repoRoot, 'packages/store/tests'), ...listFiles(repoRoot, 'tools/tests')].filter((path) => /\/postgres[^/]*\.test\.ts$/.test(path));
  return [process.execPath, '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), '--test', '--test-reporter=spec', ...files];
}

const given = process.argv.slice(2).filter((argument, index) => index > 0 || argument !== '--');
const [command = '', ...args] = given.length === 0 ? defaultCommand() : given;
const engine = findEngine();
const port = await freePort();
const name = `ameen-test-postgres-${process.pid}`;
const remove = () => run(engine, ['rm', '--force', '--volumes', name]);
process.on('SIGINT', () => {
  remove();
  process.exit(130);
});
try {
  // The image's own configuration, as in CI. Tests that need another setting make it for their own database.
  const started = run(engine, ['run', '--detach', '--name', name, '--publish', `127.0.0.1:${port}:5432`, '--env', `POSTGRES_PASSWORD=${PASSWORD}`, IMAGE]);
  if (started.status !== 0) throw new Error(`${engine} could not start ${IMAGE}: ${started.stderr}`);
  const url = `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`;
  await untilReady(url);
  console.log(`test:postgres: ${IMAGE} under ${engine} on port ${port}`);
  const { status, error } = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, TEST_POSTGRES_URL: url, REQUIRE_POSTGRES: '1' } });
  if (error) console.error(error.message);
  process.exitCode = status ?? 1;
} finally {
  remove();
}
