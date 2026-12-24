import { statementsOf, tokenize, type SqlDialect, type Statement, type Token } from './tokens.js';

/*
 * Decides which statements a migration may contain without a word of explanation. The list is of
 * what is allowed, not of what is forbidden: a statement nobody thought of is refused. A line
 * `-- accept: <reason>` above a statement lets that one statement through.
 */

interface Objection {
  readonly problem: string;
  /** Also refused in a contract migration: it can weaken the separation of tenants, or hides what it does. */
  readonly always?: boolean;
}

/** One statement in a normal form: words in capitals, `'s'` for text, `0` for numbers, `"n"` for the n-th quoted name. */
interface Shape {
  readonly text: string;
  readonly tokens: readonly Token[];
}

const NAME = '(?:"\\d+"|[\\p{L}\\p{N}_$]+)';
const PATH = `${NAME}(?:\\.${NAME})*`;
const TYPE = '(?:TEXT|INTEGER|INT|BIGINT|SMALLINT|REAL|DOUBLE PRECISION|NUMERIC|BOOLEAN|JSONB?|BYTEA|BLOB|UUID|DATE|TIMESTAMPTZ|TIMESTAMP)(?: \\( 0(?: , 0)? \\))?(?: \\[ \\])*';
const LITERAL = `(?:'s'|(?:- )?0|TRUE|FALSE)(?: : : ${TYPE})?`;
const pattern = (text: string): RegExp => new RegExp(text, 'u');

const ACCEPT = /^-- accept: \S.{9,}/;
const ADD_COLUMN = pattern(`^ADD (?:COLUMN )?(?:IF NOT EXISTS )?${NAME} ${TYPE}(?: COLLATE ${PATH})?(?: NOT NULL DEFAULT ${LITERAL}| DEFAULT ${LITERAL}(?: NOT NULL)?| DEFAULT NULL| NULL)?$`);
const LOOSEN_COLUMN = pattern(`^ALTER (?:COLUMN )?${NAME} (?:DROP NOT NULL|SET DEFAULT .+)$`);
const CREATE_TABLE = pattern(`^CREATE TABLE (IF NOT EXISTS )?(${PATH}) (?=\\()`);
const TABLE_OPTIONS = /^(?: (?:STRICT|WITHOUT ROWID|,))*$/;
const CREATE_INDEX = pattern(`^CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(${NAME}) ON (?:ONLY )?(${PATH}) `);
const DROP_INDEX = pattern(`^DROP INDEX CONCURRENTLY (IF EXISTS )?(${PATH})$`);
const CREATE_POLICY = pattern(`^CREATE POLICY ${NAME} ON (${PATH})(?: |$)`);
const ALTER_TABLE = pattern(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${PATH}) (.+)$`);
const GRANT = pattern(`^GRANT (?:(?:SELECT|INSERT|UPDATE|DELETE)(?: , (?:SELECT|INSERT|UPDATE|DELETE))* ON (?:TABLE )?${PATH}(?: , ${PATH})*|USAGE ON SCHEMA ${PATH}|EXECUTE ON FUNCTION .+) TO AMEEN_APP$`);
const CALL = pattern(`(?:^|[^\\p{L}])${NAME} \\(`);

const ANYWHERE: readonly (readonly [RegExp, string])[] = [
  [/\b(?:DISABLE|NO FORCE) ROW LEVEL SECURITY\b/, 'switches row-level security off'],
  [/\bBYPASSRLS\b/, 'lets a role around row-level security'],
  [/\bSECURITY DEFINER\b/, 'creates a function that runs with the rights of the owner'],
  [/\bOWNER TO\b|^REASSIGN\b/, 'changes who owns a table or function'],
  [/^(?:DROP|ALTER) POLICY\b/, 'changes a row-level security policy'],
  [/^(?:CREATE|ALTER|DROP) (?:ROLE|USER|GROUP)\b|^SET (?:LOCAL |SESSION )?(?:ROLE|SESSION|ROW_SECURITY)\b/, 'changes roles'],
  [/^GRANT (?!.* ON )/, 'makes one role a member of another'],
  // Last, as `hiddenIn` leaves it out: every block has a BEGIN.
  [/^(?:BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE)\b/, 'interferes with the transaction of the migration'],
];
const BREAKING = /\b(?:DROP|RENAME|TRUNCATE|DELETE|UPDATE|REVOKE|ADD CONSTRAINT|SET NOT NULL|(?:SET DATA )?TYPE|ATTACH|DETACH)\b/;

function shapeOf(tokens: readonly Token[]): Shape {
  const parts = tokens.map(({ kind, value }, index) => {
    if (kind === 'word') return value.toUpperCase();
    if (kind === 'symbol') return value;
    return { name: `"${index}"`, text: "'s'", number: '0', comment: '' }[kind];
  });
  return { text: parts.join(' ').replaceAll(' . ', '.'), tokens };
}

/** The table a path in a shape means. The schema is always this store's own, so naming it changes nothing. */
function nameOf(path: string, { tokens }: Shape): string {
  const parts = path.split('.').map((part) => (part.startsWith('"') ? (tokens[Number(part.slice(1, -1))] as Token).value : part.toLowerCase()));
  return parts.join('.').replace(/^ameen\./, '');
}

/** The parts between commas that stand outside parentheses. */
function actionsOf(text: string): string[] {
  const actions = [''];
  let depth = 0;
  for (const part of text.split(' ')) {
    if (part === ',' && depth === 0) actions.push('');
    else actions[actions.length - 1] += `${part} `;
    depth += part === '(' ? 1 : part === ')' ? -1 : 0;
  }
  return actions.map((action) => action.trim());
}

/** What follows the first group in parentheses. */
function afterGroup(text: string): string {
  let depth = 0;
  for (const { 0: mark, index } of text.matchAll(/[()]/g)) {
    depth += mark === '(' ? 1 : -1;
    if (depth === 0) return text.slice(index + 1);
  }
  return ' (';
}

/** What a block or a string of dynamic SQL would do, as far as its words tell, for the message. */
function hiddenIn(tokens: readonly Token[], dialect: SqlDialect): string[] {
  return tokens.filter(({ kind }) => kind === 'text').flatMap(({ value }) => {
    try {
      const inner = tokenize(value, dialect).filter(({ kind }) => kind !== 'comment');
      const { text } = shapeOf(inner);
      const found = [...ANYWHERE.slice(0, -1).map(([search]) => search), BREAKING].flatMap((search) => search.exec(text)?.[0] ?? []);
      return [...found, ...hiddenIn(inner, dialect)];
    } catch {
      return [];
    }
  });
}

/** Judges the statements of one file in order, because what a file creates itself nobody uses yet. */
class Judge {
  readonly #created = new Set<string>();
  constructor(
    private readonly dialect: SqlDialect,
    private readonly inTransaction: boolean,
  ) {}

  objection(statement: Statement): Objection | undefined {
    const shape = shapeOf(statement.tokens);
    const { text } = shape;
    if (/^(?:DO|EXECUTE|CALL)\b/.test(text)) {
      const hidden = [...new Set(hiddenIn(statement.tokens, this.dialect))].join(', ');
      return { problem: `runs code that this check cannot follow${hidden && ` (it contains ${hidden})`}`, always: true };
    }
    const weakening = ANYWHERE.find(([search]) => search.test(text));
    if (weakening) return { problem: weakening[1], always: true };
    if (text.startsWith('GRANT ')) return GRANT.test(text) ? undefined : { problem: 'grants more than reading and writing rows, or to someone other than ameen_app', always: true };
    const known = [this.#table(shape), this.#index(shape), this.#policy(shape), this.#alter(shape), this.#harmless(shape)].find((verdict) => verdict !== undefined);
    if (known) return known === 'fine' ? undefined : known;
    const breaking = BREAKING.exec(text)?.[0];
    return { problem: breaking ? `${breaking} disturbs the release that is still running` : 'is of a kind this check does not know' };
  }

  #table(shape: Shape): 'fine' | undefined {
    const [start = '', conditional, path] = CREATE_TABLE.exec(shape.text) ?? [];
    if (path === undefined || !TABLE_OPTIONS.test(afterGroup(shape.text.slice(start.length)))) return undefined;
    const referred = [...shape.text.matchAll(new RegExp(`\\bREFERENCES (${PATH})`, 'gu'))].map((found) => nameOf(found[1] as string, shape));
    const name = nameOf(path, shape);
    if (referred.some((table) => table !== name && !this.#created.has(table))) return undefined;
    if (conditional === undefined) this.#created.add(name);
    return 'fine';
  }

  #index(shape: Shape): Objection | 'fine' | undefined {
    const [, unique, concurrently, , path] = CREATE_INDEX.exec(shape.text) ?? [];
    if (path === undefined) return undefined;
    if (concurrently && this.inTransaction) return { problem: 'CONCURRENTLY needs the second line "-- transaction: none"', always: true };
    if (this.#created.has(nameOf(path, shape))) return 'fine';
    if (unique) return { problem: 'a UNIQUE INDEX on an existing table refuses rows that the running release may write' };
    if (this.dialect === 'postgres' && !concurrently) return { problem: 'building an index blocks writes to an existing table; use CONCURRENTLY in a file with "-- transaction: none"' };
    return 'fine';
  }

  #policy(shape: Shape): Objection | 'fine' | undefined {
    const path = CREATE_POLICY.exec(shape.text)?.[1];
    if (path === undefined) return undefined;
    return this.#created.has(nameOf(path, shape)) ? 'fine' : { problem: 'adds a row-level security policy to an existing table, which can only widen who sees its rows', always: true };
  }

  #alter(shape: Shape): Objection | 'fine' | undefined {
    const [, path, actions] = ALTER_TABLE.exec(shape.text) ?? [];
    if (path === undefined || actions === undefined) return undefined;
    if (this.#created.has(nameOf(path, shape))) return 'fine';
    const disturbing = actionsOf(actions).find((action) => !ADD_COLUMN.test(action) && !LOOSEN_COLUMN.test(action));
    if (disturbing === undefined) return 'fine';
    const words = disturbing.replace(/"(\d+)"/g, (_, index: string) => `"${(shape.tokens[Number(index)] as Token).value}"`);
    return { problem: `"${words}" can disturb the release that is still running; a new column must be nullable or have a constant default` };
  }

  #harmless({ text }: Shape): 'fine' | undefined {
    if (/^COMMENT ON\b/.test(text) || /^CREATE FUNCTION\b/.test(text)) return 'fine';
    // Without function calls: a function can do anything.
    if (/^SELECT\b/.test(text) && !/\bINTO\b/.test(text) && !CALL.test(text)) return 'fine';
    const values = pattern(`^INSERT INTO ${PATH}(?: \\( [^()]* \\))? VALUES (.+)$`).exec(text)?.[1]?.replace('ON CONFLICT (', 'ON CONFLICT , (');
    return values !== undefined && !CALL.test(values) && !/\b(?:SELECT|UPDATE)\b/.test(values) ? 'fine' : undefined;
  }
}

export interface OnlineIndex {
  readonly name: string;
  readonly action: 'create' | 'drop';
}

/** The single statement that a migration outside a transaction may hold. Both forms can be repeated after a failure. */
function onlineIndex(statements: readonly Statement[], dialect: SqlDialect): OnlineIndex | string {
  if (dialect !== 'postgres') return '"-- transaction: none" is only for PostgreSQL';
  const shape = shapeOf(statements[0]?.tokens ?? []);
  const [, , concurrently, created] = CREATE_INDEX.exec(shape.text) ?? [];
  const [, ifExists, dropped] = DROP_INDEX.exec(shape.text) ?? [];
  if (statements.length === 1 && concurrently && created) return { name: nameOf(created, shape), action: 'create' };
  if (statements.length === 1 && ifExists && dropped) return { name: nameOf(dropped, shape), action: 'drop' };
  return 'without a transaction a file may hold one CREATE INDEX CONCURRENTLY <name> or one DROP INDEX CONCURRENTLY IF EXISTS <name>, and nothing else';
}

export interface Checked {
  readonly problem?: string;
  readonly index?: OnlineIndex;
}

/** Throws `UnreadableSql` for text it cannot tokenize. */
export function checkMigration(sql: string, dialect: SqlDialect, phase: 'expand' | 'contract', inTransaction: boolean): Checked {
  const statements = statementsOf(tokenize(sql, dialect));
  const index = inTransaction ? undefined : onlineIndex(statements, dialect);
  if (typeof index === 'string') return { problem: index };
  const judge = new Judge(dialect, inTransaction);
  for (const [position, statement] of statements.entries()) {
    const objection = judge.objection(statement);
    if (!objection || (phase === 'contract' && !objection.always)) continue;
    if (statement.remarks.some((remark) => ACCEPT.test(remark))) continue;
    const way = objection.always ? '' : 'move it to a contract migration in a later release than the code that stops using it, or ';
    return { problem: `statement ${position + 1} ${objection.problem}; ${way}put "-- accept: <reason>" on the line above it` };
  }
  return index ? { index } : {};
}
