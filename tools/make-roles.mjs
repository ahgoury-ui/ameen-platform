/**
 * Makes the roles, the database and the extension of docs/guides/store.md on a managed PostgreSQL, whose address is
 * reached from its own network alone: as a job there, once before the first migration. Done again it changes the
 * two passwords to those it is given, and nothing else.
 * Usage: node tools/make-roles.mjs, with env: or file: references
 *   ADMIN_URL_REF         address of PostgreSQL with the administrator, and with or without the password
 *   ADMIN_PASSWORD_REF    the administrator's password, where the address has none
 *   OWNER_PASSWORD_REF    of ameen_owner, which only the migration has
 *   SERVICE_PASSWORD_REF  of ameen_service, which the server has
 */
import { readFileSync } from 'node:fs';
import { isPlatformError, parseSecretRef } from '@ameen/kernel';
import { makePostgresRoles } from '@ameen/store';

/** @param {string} variable */
function secret(variable) {
  const ref = process.env[variable];
  if (!ref) throw new Error(`${variable} must name a secret, as env:NAME or file:path`);
  const { scheme, locator } = parseSecretRef(ref);
  const value = scheme === 'env' ? process.env[locator] : scheme === 'file' ? readFileSync(locator, 'utf8').trim() : undefined;
  if (!value) throw new Error(`cannot resolve the secret reference of ${variable} here; use env: or file:`);
  return value;
}

try {
  const given = secret('ADMIN_URL_REF');
  if (!URL.canParse(given)) throw new Error('ADMIN_URL_REF leads to no address');
  const admin = new URL(given);
  if (process.env['ADMIN_PASSWORD_REF']) admin.password = encodeURIComponent(secret('ADMIN_PASSWORD_REF'));
  await makePostgresRoles({ adminUrl: admin.href, ownerPassword: secret('OWNER_PASSWORD_REF'), servicePassword: secret('SERVICE_PASSWORD_REF') });
  console.log('make-roles: the roles ameen_owner, ameen_service and ameen_app, the database ameen and its extension are there');
} catch (error) {
  console.error(`make-roles: ${isPlatformError(error) ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
