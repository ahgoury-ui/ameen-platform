/**
 * Runs a command against a throwaway PostgreSQL with pgvector, started with podman or docker.
 * Without arguments the command is the PostgreSQL test files of the store.
 * Usage: node tools/test-postgres.mjs [<command> <args...>], for example: node tools/verify.mjs
 */
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { listFiles, repoRoot } from './lib/files.mjs';

const IMAGE = 'docker.io/pgvector/pgvector:pg17';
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
  for (let attempt = 0; attempt < 120; attempt += 1) {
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
  throw new Error('PostgreSQL did not become ready');
}

/** @returns {string[]} */
function defaultCommand() {
  const files = listFiles(repoRoot, 'packages/store/tests').filter((path) => /postgres[^/]*\.test\.ts$/.test(path));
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
  // Data is thrown away, so nothing is gained by waiting for the disk.
  const started = run(engine, ['run', '--detach', '--name', name, '--publish', `127.0.0.1:${port}:5432`, '--env', `POSTGRES_PASSWORD=${PASSWORD}`, IMAGE,
    '-c', 'fsync=off', '-c', 'full_page_writes=off', '-c', 'max_connections=200']);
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
