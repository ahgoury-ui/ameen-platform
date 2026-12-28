import { ErrorCodes, PlatformError } from '@ameen/kernel';
import { postgresSource, postgresTarget } from './postgres.js';
import { sqliteSource, sqliteTarget } from './sqlite.js';
import type { CopyPlace, CopyShape, CopySource, CopyTarget } from './types.js';

export type { CopyPlace, CopyRow, CopyShape, CopySource, CopyTable, CopyTarget, CopyValue } from './types.js';

/** Opens one moment of a database for copying, while others go on writing. PostgreSQL: with the role for backups (docs/guides/store.md). */
export function openCopySource(place: CopyPlace): Promise<CopySource> {
  return place.kind === 'sqlite' ? sqliteSource(place.path) : postgresSource(place.url);
}

/** Makes a new database for a copy of this shape. Refuses a place where there is one already. PostgreSQL: with the owner role. */
export async function openCopyTarget(place: CopyPlace, shape: CopyShape): Promise<CopyTarget> {
  if (place.kind !== shape.database) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `the copy is of a ${shape.database} database and cannot be loaded into ${place.kind}`);
  return place.kind === 'sqlite' ? sqliteTarget(place.path, shape) : postgresTarget(place.url, shape);
}
