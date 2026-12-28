import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { pendingMigrations, type AppliedMigration, type Migration } from '../sql/migrations.js';
import type { CopyShape, CopyTable } from './types.js';

export const MIGRATIONS_TABLE = 'schema_migrations';
export const ERASURES_TABLE = 'erasures';

/** What a portion holds before it is handed on. A single row can be larger: a value has up to 4 MiB, a file up to 16. */
export const PORTION_BYTES = 4 * 1024 * 1024;

export const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export function notEmpty(what: string): PlatformError {
  return new PlatformError(ErrorCodes.CONFLICT, `${what}: a copy is loaded into an empty place only, and nothing was changed`);
}

/** The part of this build's migrations that the copy was made with. Refuses a copy whose schema this build does not know. */
export function migrationsOf(shape: CopyShape, known: readonly Migration[]): Migration[] {
  const versions = new Set(known.map(({ version }) => version));
  const strange = shape.migrations.find(({ version }) => !versions.has(version));
  if (strange) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `the copy has the schema ${strange.version}, which this release does not know: restore it with the release that made it, or a later one`);
  if (shape.migrations.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the copy names no schema');
  const pending = new Set(pendingMigrations(known, shape.migrations));
  return known.filter((migration) => !pending.has(migration));
}

export function checkSource(applied: readonly AppliedMigration[]): void {
  if (applied.length === 0) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the database holds no schema: there is nothing to copy');
  // Refuses a database that is itself a restore that was cut off.
  pendingMigrations([], applied);
}

/** The tables a copy brings must be the ones its schema makes, column by column: what has no place would be lost without a word. */
export function checkTables(shape: CopyShape, found: readonly CopyTable[]): void {
  const said = (tables: readonly CopyTable[]): string => tables.map(({ name, columns }) => `${name}(${[...columns].sort().join()})`).sort().join('\n');
  if (said(shape.tables) !== said(found)) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the tables in the copy are not those of the schema it names');
}
