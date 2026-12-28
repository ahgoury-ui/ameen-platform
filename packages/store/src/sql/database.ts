import { ErrorCodes, PlatformError, type MigrateOptions, type TenantId } from '@ameen/kernel';
import type { LeaseRequest, LeaseRow } from '../backend.js';
import type { ChangeSource } from '../changes.js';

export type SqlValue = string | number | null | Uint8Array | readonly number[] | readonly string[];

/** What differs between the databases inside otherwise shared SQL. */
export interface Dialect {
  /** Suffix that locks the rows read until the transaction ends. Empty where a transaction locks the whole database. */
  readonly lock: string;
  readonly skipLocked: string;
  /** Suffix that makes a text expression compare by code point. Columns already do. */
  readonly byCodePoint: string;
  /** SQL for the place of the running transaction in the order of changes: see `ChangeSource.look`. */
  readonly position: string;
  /** A unit vector as the `embedding` column takes it. */
  vector(vector: Float32Array): SqlValue;
  /** SQL for the dot product of the `embedding` column and a parameter, added up in 64 bits: the score that callers see. */
  similarity(parameter: string): string;
  /** SQL for a dot product that may be off by half of `margin`, if the database has a faster one. */
  nearness(parameter: string): string;
  /** Twice the largest error of `nearness` for unit vectors of this length. */
  margin(length: number): number;
}

/** One transaction. Parameters are written `$1`, `$2` in every dialect. */
export interface SqlTx {
  readonly dialect: Dialect;
  /** The time of this transaction, in milliseconds: one clock for all nodes. */
  readonly now: number;
  all<R>(sql: string, params: readonly SqlValue[]): Promise<R[]>;
  /** Returns how many rows were written. */
  run(sql: string, params: readonly SqlValue[]): Promise<number>;
}

export type Mode = 'read' | 'write';

export interface SqlDatabase extends ChangeSource {
  /**
   * A transaction for one tenant. Every statement in it names the tenant as well. One that writes is
   * refused while the tenant is being erased and after, until a tenant is made again under its id.
   */
  tenant<T>(tenantId: TenantId, mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T>;
  /** A transaction of the erasure that made this mark: it waits for the writing ones that began before it, and those that begin after it are refused. */
  erasing<T>(tenantId: TenantId, mark: string, work: (tx: SqlTx) => Promise<T>): Promise<T>;
  /** A transaction on the tables that belong to no tenant. */
  platform<T>(mode: Mode, work: (tx: SqlTx) => Promise<T>): Promise<T>;
  /** Called first in the appending transaction, so that other nodes hear of it exactly when it commits. */
  announce(tx: SqlTx): Promise<void>;
  leaseJobs(queues: readonly string[], request: LeaseRequest): Promise<readonly LeaseRow[]>;
  sweepExpired(limit: number): Promise<number>;
  migrate(options?: MigrateOptions): Promise<readonly string[]>;
  ready(): Promise<void>;
  close(force: boolean): Promise<void>;
}

/** A tenant that is gone, or on its way out, takes no more rows: whoever still writes for it is late. */
export function assertOpen(open: boolean, mark: string | undefined): void {
  if (open) return;
  if (mark === undefined) throw new PlatformError(ErrorCodes.NOT_FOUND, 'the tenant is being erased, or was');
  throw new PlatformError(ErrorCodes.CONFLICT, 'this erasure is over: a tenant was made again under the id');
}

export async function first<R>(tx: SqlTx, sql: string, params: readonly SqlValue[]): Promise<R | undefined> {
  return (await tx.all<R>(sql, params))[0];
}

const ATTEMPTS = 20;

/**
 * Repeats a step that found a row changed under it. A row that does not exist cannot be locked, so
 * two transactions may both try to create it; the loser sees the winner's row on its next attempt.
 */
export async function untilSettled<T>(step: () => Promise<T | undefined>): Promise<T> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const result = await step();
    if (result !== undefined) return result;
  }
  throw new PlatformError(ErrorCodes.UNAVAILABLE, 'a row kept changing while it was being written');
}

/** `($1, $2), ($3, $4)` for a multi-row insert, and its parameters in one list. */
export function valuesOf(rows: readonly (readonly SqlValue[])[]): { readonly sql: string; readonly params: SqlValue[] } {
  let next = 0;
  const sql = rows.map((row) => `(${row.map(() => `$${(next += 1)}`).join(', ')})`).join(', ');
  return { sql, params: rows.flat(1) as SqlValue[] };
}

/** Rows per insert statement: well below the parameter limits of both databases. */
const CHUNK = 200;

export function chunks<T>(rows: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, index) => rows.slice(index * CHUNK, (index + 1) * CHUNK));
}
