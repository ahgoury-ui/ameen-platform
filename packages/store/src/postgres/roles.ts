import { ErrorCodes, PlatformError, postgresPasswordVerifier } from '@ameen/kernel';
import type pg from 'pg';
import { connectionConfig, loadDriver, translate } from './driver.js';
import { APP_ROLE } from './session.js';

export interface PostgresRolesOptions {
  /** Connection string of the administrator that a managed database gives: no superuser, but one that may make roles and databases. */
  readonly adminUrl: string;
  readonly ownerPassword: string;
  readonly servicePassword: string;
}

const OWNER = 'ameen_owner';
const SERVICE = 'ameen_service';
const DATABASE = 'ameen';
/** Short ones are guessed, and this address is reached by whoever is in the network. */
const SHORTEST = 24;

type Found = { readonly wide: boolean };

async function login(client: pg.Client, name: string, password: string): Promise<void> {
  const { rows } = await client.query<Found>('SELECT rolsuper OR rolbypassrls AS wide FROM pg_roles WHERE rolname = $1', [name]);
  if (rows[0]?.wide) throw new PlatformError(ErrorCodes.CONFLICT, `the role ${name} exists and would see the rows of every tenant`);
  // Never the password itself: a statement that fails is written to the log of the database as it is.
  await client.query(`${rows.length === 0 ? 'CREATE' : 'ALTER'} ROLE ${name} LOGIN PASSWORD '${postgresPasswordVerifier(password)}'`);
}

/** What belongs to the whole server: the three roles and the database. */
async function onServer(client: pg.Client, { ownerPassword, servicePassword }: PostgresRolesOptions): Promise<void> {
  const app = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  if (app.rowCount === 0) await client.query(`CREATE ROLE ${APP_ROLE} NOLOGIN`);
  await login(client, OWNER, ownerPassword);
  await login(client, SERVICE, servicePassword);
  await client.query(`GRANT ${APP_ROLE} TO ${SERVICE}`);
  // Who is no superuser gives a database only to a role it may act as. That ends with this program.
  await client.query(`GRANT ${OWNER} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
  const database = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
  if (database.rowCount === 0) await client.query(`CREATE DATABASE ${DATABASE} OWNER ${OWNER}`);
  await client.query(`REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC; GRANT CONNECT ON DATABASE ${DATABASE} TO ${APP_ROLE}`);
}

async function connected<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const driver = await loadDriver();
  const client = new driver.Client(connectionConfig(driver, url, 'ameen-roles'));
  client.on('error', () => undefined);
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Makes the roles, the database and the extension of docs/guides/store.md on a managed database, from inside
 * its network. Done again it changes nothing but the two passwords, which is how a password is changed.
 */
export async function makePostgresRoles(options: PostgresRolesOptions): Promise<void> {
  const { adminUrl, ownerPassword, servicePassword } = options;
  if (ownerPassword === servicePassword) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the owner of the tables and the server need a password each');
  if ([ownerPassword, servicePassword].some((password) => password.length < SHORTEST)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `a password has at least ${SHORTEST} characters`);
  const inside = new URL(adminUrl);
  inside.pathname = `/${DATABASE}`;
  try {
    await connected(adminUrl, async (client) => {
      try {
        await onServer(client, options);
        await connected(inside.href, (other) => other.query('CREATE EXTENSION IF NOT EXISTS vector'));
      } finally {
        await client.query(`REVOKE ${OWNER} FROM CURRENT_USER`).catch(() => undefined);
      }
    });
  } catch (error) {
    throw translate(error);
  }
}
