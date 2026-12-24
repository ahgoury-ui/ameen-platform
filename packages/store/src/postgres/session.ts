import { ErrorCodes, PlatformError } from '@ameen/kernel';
import type pg from 'pg';
import type { Dialect } from '../sql/database.js';

export const SCHEMA = 'ameen';
/** The group role that the migrations grant to. The login role of the application is a member of it. */
export const APP_ROLE = 'ameen_app';

export type VectorSearch = 'pgvector' | 'brute-force';

interface Facts {
  readonly super: boolean;
  readonly bypass: boolean;
  readonly owner: boolean;
  readonly vector_schema: string | null;
}

const FACTS = `
  SELECT r.rolsuper AS super, r.rolbypassrls AS bypass,
    EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = '${SCHEMA}' AND c.relkind IN ('r', 'p') AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owner,
    (SELECT quote_ident(n.nspname) FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector') AS vector_schema
  FROM pg_roles r WHERE r.rolname = current_user`;

/**
 * Looks at the role this process connected with, before it touches tenant data. A role that could
 * switch off or walk around row-level security is refused, so that a wrong connection string does
 * not quietly remove one of the two barriers between tenants.
 */
export async function inspectSession(client: pg.ClientBase, preferred: VectorSearch | undefined): Promise<Dialect> {
  const facts = (await client.query<Facts>(FACTS)).rows[0];
  if (!facts || facts.super || facts.bypass || facts.owner) {
    throw new PlatformError(ErrorCodes.FORBIDDEN, `the store must connect as a member of ${APP_ROLE} that is no superuser, has no BYPASSRLS and does not own the tables`);
  }
  return dialectFor(preferred === 'brute-force' ? undefined : (facts.vector_schema ?? undefined));
}

/** The rounding error of one 32-bit operation. */
const ROUNDING = 6e-8;

function dialectFor(vectorSchema: string | undefined): Dialect {
  const similarity = (parameter: string): string => `(SELECT sum(pair.x::float8 * pair.y) FROM unnest(embedding, CAST(${parameter} AS real[])) AS pair (x, y))`;
  return {
    lock: ' FOR UPDATE',
    skipLocked: ' FOR UPDATE SKIP LOCKED',
    byCodePoint: ' COLLATE "C"',
    position: 'pg_current_xact_id()',
    vector: (vector) => Array.from(vector),
    similarity,
    // <#> is the negative dot product. Names are qualified, as the extension may live in any schema.
    nearness: (parameter) =>
      vectorSchema === undefined
        ? similarity(parameter)
        : `-(CAST(embedding AS ${vectorSchema}.vector) OPERATOR(${vectorSchema}.<#>) CAST(CAST(${parameter} AS real[]) AS ${vectorSchema}.vector))`,
    // pgvector adds up in 32 bits: at most one rounding per number, for each of the two scores compared.
    margin: (length) => (vectorSchema === undefined ? 0 : 2 * (length + 2) * ROUNDING),
  };
}
