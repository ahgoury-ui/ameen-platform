/** The roles on a managed database, whose administrator is no superuser. Run with `npm run test:postgres`. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { platformScope } from '@ameen/kernel';
import { PostgresStore } from '@ameen/store';
import { adminUrl, query, withPostgres } from '../../packages/store/tests/postgres-admin.js';
import { repoRoot } from './helpers.js';

const OWNER = 'owner-password-of-this-test';
const SERVICE = 'service-password-of-this-test';
const ADMIN = 'p@ss/of:the admin%25';

function as(user: string | undefined, password: string | undefined, database: string): string {
  // Without a server the last test still runs: it opens nothing.
  const url = new URL(adminUrl || 'postgres://nobody@127.0.0.1:1/postgres');
  if (user !== undefined) url.username = user;
  if (user !== undefined) url.password = password === undefined ? '' : encodeURIComponent(password);
  url.pathname = `/${database}`;
  return url.href;
}

function run(program: string, env: Record<string, string>): { status: number | null; output: string } {
  const args = ['--no-warnings', '--conditions=ameen-source', '--import', import.meta.resolve('tsx'), join(repoRoot, 'tools', program)];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { env: { ...process.env, ...env }, encoding: 'utf8' });
  return { status, output: (stdout + stderr).trim() };
}
const makeRoles = (more: Record<string, string> = {}) => run('make-roles.mjs', {
  ADMIN_URL_REF: 'env:ADMIN_URL', ADMIN_URL: as('ameen_test_managed', undefined, 'postgres'), ADMIN_PASSWORD_REF: 'env:ADMIN_PASSWORD', ADMIN_PASSWORD: ADMIN,
  OWNER_PASSWORD_REF: 'env:OWNER_PASSWORD', OWNER_PASSWORD: OWNER, SERVICE_PASSWORD_REF: 'env:SERVICE_PASSWORD', SERVICE_PASSWORD: SERVICE, ...more,
});

await withPostgres('roles of a managed database', async () => {
  const remove = async () => {
    await query(adminUrl, 'DROP DATABASE IF EXISTS ameen WITH (FORCE)');
    for (const role of ['ameen_service', 'ameen_owner', 'ameen_test_managed']) await query(adminUrl, `DROP ROLE IF EXISTS ${role}`);
  };
  let ours = false;
  before(async () => {
    const there = await query(adminUrl, "SELECT 1 FROM pg_database WHERE datname = 'ameen'");
    assert.equal(there.length, 0, 'this server has a database "ameen", which this test would remove');
    ours = true;
    await remove();
    // Other test files make this role as well, and theirs is the superuser's. The administrator of a cloud makes its own.
    await query(adminUrl, 'SELECT pg_advisory_lock(4711)', 'CREATE ROLE ameen_app NOLOGIN').catch(() => undefined);
    await query(adminUrl, [`CREATE ROLE ameen_test_managed LOGIN NOSUPERUSER CREATEROLE CREATEDB PASSWORD '${ADMIN}'`, 'GRANT ameen_app TO ameen_test_managed WITH ADMIN OPTION'].join('; '));
  });
  after(() => (ours ? remove() : undefined));

  test('an administrator who is no superuser makes the roles and the database, says which step it may not do, and goes on where it stopped', async () => {
    const first = makeRoles();
    assert.equal(first.status, 1);
    assert.match(first.output, /^make-roles: forbidden: .*extension "vector"/, first.output);
    // What a cloud lets its administrator do, and a server of one's own does not.
    await query(as(undefined, undefined, 'ameen'), 'CREATE EXTENSION vector');
    const second = makeRoles();
    assert.deepEqual([second.status, second.output.split(':')[0]], [0, 'make-roles'], second.output);
  });

  test('each role may do what it is for: the owner migrates, the server serves, with the password from beside the address', async () => {
    const owner = run('migrate.mjs', { STORE: 'postgres', STORE_URL_REF: 'env:DATABASE_URL', DATABASE_URL: as('ameen_owner', undefined, 'ameen'), PGPASSWORD: OWNER });
    assert.match(owner.output, /^migrate: applied 0001_initial/, owner.output);
    const store = new PostgresStore({ url: as('ameen_service', SERVICE, 'ameen'), poolSize: 2 });
    await store.platform.ready(platformScope()).finally(() => store.platform.close(platformScope()));
    const rights = await query<{ rolname: string; wide: boolean }>(adminUrl, "SELECT rolname, rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb AS wide FROM pg_roles WHERE rolname IN ('ameen_app', 'ameen_owner', 'ameen_service') ORDER BY 1");
    assert.deepEqual(rights, [{ rolname: 'ameen_app', wide: false }, { rolname: 'ameen_owner', wide: false }, { rolname: 'ameen_service', wide: false }]);
  });

  test('afterwards the administrator may not act as the owner, and nobody else may enter', async () => {
    const [found] = await query<{ acts: boolean; enters: boolean }>(adminUrl, "SELECT pg_has_role('ameen_test_managed', 'ameen_owner', 'SET') AS acts, has_database_privilege('ameen_test_managed', 'ameen', 'CONNECT') AS enters");
    // It is a member of ameen_app here, for the reason above, and by that it may connect.
    assert.deepEqual(found, { acts: false, enters: true });
    const [open] = await query<{ everybody: number }>(adminUrl, "SELECT count(*)::int AS everybody FROM pg_database, aclexplode(datacl) WHERE datname = 'ameen' AND grantee = 0");
    assert.equal(open?.everybody, 0);
  });

  test('done again with another password it changes that, and the old one is refused', async () => {
    const changed = 'another-password-of-this-test';
    assert.equal(makeRoles({ SERVICE_PASSWORD: changed }).status, 0);
    await query(as('ameen_service', changed, 'ameen'), 'SELECT 1');
    await assert.rejects(query(as('ameen_service', SERVICE, 'ameen'), 'SELECT 1'), /password authentication failed/);
  });

  test('no statement has a password in it: the server is given what it would make of one', async () => {
    // A server that is told to keep passwords in the old way does so with each password it is given, and leaves what is made already.
    await query(adminUrl, "ALTER ROLE ameen_test_managed SET password_encryption = 'md5'");
    assert.equal(makeRoles().status, 0);
    await query(adminUrl, 'ALTER ROLE ameen_test_managed RESET password_encryption');
    const kept = await query<{ rolpassword: string }>(adminUrl, "SELECT rolpassword FROM pg_authid WHERE rolname IN ('ameen_owner', 'ameen_service')");
    assert.deepEqual(kept.map(({ rolpassword }) => rolpassword.split('$')[0]), ['SCRAM-SHA-256', 'SCRAM-SHA-256']);
    await query(as('ameen_service', SERVICE, 'ameen'), 'SELECT 1');
  });

  test('a role that sees the rows of every tenant is not taken over', async () => {
    await query(adminUrl, 'ALTER ROLE ameen_service BYPASSRLS');
    const { status, output } = makeRoles();
    await query(adminUrl, 'ALTER ROLE ameen_service NOBYPASSRLS');
    assert.equal(status, 1);
    assert.match(output, /conflict: the role ameen_service exists and would see the rows of every tenant/);
  });
});

test('short passwords, one for both roles, and missing names are refused before anything is opened, and no value is said', () => {
  const nowhere = { ADMIN_URL: 'postgres://admin@127.0.0.1:1/postgres' };
  for (const [more, said] of [
    [{ SERVICE_PASSWORD: 'planted' }, /at least 24 characters/],
    [{ SERVICE_PASSWORD: OWNER }, /need a password each/],
    [{ OWNER_PASSWORD_REF: '' }, /OWNER_PASSWORD_REF must name a secret/],
    [{ OWNER_PASSWORD: '' }, /cannot resolve the secret reference of OWNER_PASSWORD_REF/],
    [{ ADMIN_URL: 'planted' }, /leads to no address/],
    [{}, /^make-roles: unavailable/],
  ] as const) {
    const { status, output } = makeRoles({ ...nowhere, ...more });
    assert.equal(status, 1);
    assert.match(output, said);
    for (const value of ['planted', OWNER, SERVICE, ADMIN]) assert.ok(!output.includes(value), output);
  }
});
