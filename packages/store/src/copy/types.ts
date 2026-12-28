/** A copy of everything a database holds, table by table: what a backup is written from and a restore is loaded into. Decision 0101. */
import type { AppliedMigration } from '../sql/migrations.js';

export type CopyValue = string | number | null | Uint8Array;
export type CopyRow = readonly CopyValue[];

export interface CopyTable {
  readonly name: string;
  readonly columns: readonly string[];
}

export interface CopyShape {
  /** A copy is loaded into the kind of database it came from. */
  readonly database: 'sqlite' | 'postgres';
  /** The schema the rows belong to. */
  readonly migrations: readonly AppliedMigration[];
  readonly tables: readonly CopyTable[];
}

/** One moment of a database that is in use. Reading it holds nobody up. */
export interface CopySource {
  readonly shape: CopyShape;
  /** Every row of a table, in portions. */
  rows(table: CopyTable): AsyncIterable<readonly CopyRow[]>;
  close(): Promise<void>;
}

/** A new database that nobody can take for a finished one until `publish`. */
export interface CopyTarget {
  /** Where a store finds it meanwhile, to look at what was loaded. For SQLite another file than in the end. */
  readonly path: string | undefined;
  /** Tenants that were being erased when the copy was made: only a part of what they had is there. */
  readonly erasing: ReadonlySet<string>;
  write(table: string, rows: readonly CopyRow[]): Promise<void>;
  /** Commits what was written, and brings the schema up to this release. */
  loaded(): Promise<void>;
  publish(): Promise<void>;
  /** Takes away everything that was made. */
  discard(): Promise<void>;
}

/** Where a copy is taken from or loaded into. */
export type CopyPlace = { readonly kind: 'sqlite'; readonly path: string } | { readonly kind: 'postgres'; readonly url: string };
