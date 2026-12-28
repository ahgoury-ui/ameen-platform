import { foreignCall } from './calls.js';
import { statementsOf, tokenize, type SqlDialect, type Statement, type Token } from './tokens.js';

/*
 * Decides which statements a migration may contain without a word of explanation. The list is of
 * what is allowed, not of what is forbidden: a statement nobody thought of is refused. A line
 * `-- accept: <reason>` above a statement lets that one statement through.
 */

interface Objection {
  readonly problem: string;
  /** Also refused in a contract migration: it can weaken the separation of tenants, hides what it does, or is unknown. */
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
const ALTER_TABLE = pattern(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(${PATH}) (.+)$`);
/** Changes to an existing table that a contract migration may make. */
const CONTRACT_ACTION = /^(?:ADD|ALTER|DROP|RENAME|VALIDATE CONSTRAINT|ENABLE ROW LEVEL SECURITY|FORCE ROW LEVEL SECURITY)\b/;
/** Changes to a table that the same file created. */
const NEW_TABLE_ACTION = /^(?:ADD|ALTER|ENABLE ROW LEVEL SECURITY|FORCE ROW LEVEL SECURITY)\b/;
const CONTRACT = /^(?:DROP (?:TABLE|INDEX|VIEW|SEQUENCE)|ALTER INDEX|TRUNCATE|DELETE FROM|UPDATE)\b/;

const NEEDS_REASON: readonly (readonly [RegExp, string])[] = [
  [/\b(?:DISABLE|NO FORCE) ROW LEVEL SECURITY\b/, 'switches row-level security off'],
  [/\bBYPASSRLS\b/, 'lets a role around row-level security'],
  [/\bSECURITY DEFINER\b/, 'creates a function that runs with the rights of the owner'],
  [/\bOWNER TO\b|^REASSIGN\b/, 'changes who owns a table or function'],
  [/^(?:CREATE|ALTER|DROP) POLICY\b/, 'changes who sees which rows'],
  [/^(?:CREATE|ALTER|DROP) (?:ROLE|USER|GROUP)\b|^SET (?:LOCAL |SESSION )?(?:ROLE|SESSION|ROW_SECURITY)\b/, 'changes roles'],
  [/^(?:GRANT|REVOKE|ALTER DEFAULT PRIVILEGES)\b/, 'changes who may do what'],
  [/^(?:CREATE|ALTER|DROP) (?:OR REPLACE )?(?:TEMP |TEMPORARY |CONSTRAINT |TRUSTED |PROCEDURAL )*(?:FUNCTION|PROCEDURE|ROUTINE|TRIGGER|RULE|EVENT TRIGGER|OPERATOR|CAST|AGGREGATE|EXTENSION|LANGUAGE)\b/, 'defines code that runs later'],
  [/^(?:DO|EXECUTE|CALL)\b/, 'runs code that this check cannot follow'],
  // Last, as `hiddenIn` leaves it out: every block has a BEGIN.
  [/^(?:BEGIN|START|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|PREPARE)\b/, 'interferes with the transaction of the migration'],
];
/** What an accepted statement may be without disturbing a release that knows nothing of it. */
const ONLY_NEW = /^(?:GRANT|CREATE (?:FUNCTION|PROCEDURE|POLICY|EXTENSION))\b(?!.* AS RESTRICTIVE\b)/;
const BREAKING = /\b(?:DROP|RENAME|TRUNCATE|DELETE|UPDATE|REVOKE|GRANT|ADD CONSTRAINT|SET NOT NULL|(?:SET DATA )?TYPE|ATTACH|DETACH)\b/;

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
      const found = [...NEEDS_REASON.slice(0, -1).map(([search]) => search), BREAKING].flatMap((search) => search.exec(text)?.[0] ?? []);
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

  objection({ tokens }: Statement): Objection | undefined {
    const shape = shapeOf(tokens);
    const { text } = shape;
    const [, reason] = NEEDS_REASON.find(([search]) => search.test(text)) ?? [];
    if (reason) {
      const hidden = [...new Set(hiddenIn(tokens, this.dialect))].join(', ');
      return { problem: `${reason}${hidden && ` (it contains ${hidden})`}`, always: true };
    }
    if (/^COMMENT ON\b/.test(text)) return undefined;
    const call = foreignCall(tokens);
    if (call) return { problem: `may call a function that is not on the list of harmless ones: ${call}`, always: true };
    const verdict = this.#table(shape) ?? this.#index(shape) ?? this.#alter(shape) ?? this.#harmless(shape);
    if (verdict) return verdict === 'fine' ? undefined : verdict;
    if (CONTRACT.test(text)) return { problem: `${BREAKING.exec(text)?.[0] ?? 'ALTER INDEX'} disturbs the release that is still running` };
    return { problem: 'is of a kind this check does not know', always: true };
  }

  /** Whether a foreign key points to a table that already existed: it would refuse what the running release does there. */
  #refersToOld(shape: Shape, text: string, own: string): boolean {
    const referred = [...text.matchAll(new RegExp(`\\bREFERENCES (${PATH})`, 'gu'))].map((found) => nameOf(found[1] as string, shape));
    return referred.some((table) => table !== own && !this.#created.has(table));
  }

  #table(shape: Shape): Objection | 'fine' | undefined {
    const [start = '', conditional, path] = CREATE_TABLE.exec(shape.text) ?? [];
    if (path === undefined || !TABLE_OPTIONS.test(afterGroup(shape.text.slice(start.length)))) return undefined;
    const name = nameOf(path, shape);
    if (this.#refersToOld(shape, shape.text, name)) return { problem: 'REFERENCES an existing table, which disturbs the release that is still running' };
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

  #alter(shape: Shape): Objection | 'fine' | undefined {
    const [, path, actions] = ALTER_TABLE.exec(shape.text) ?? [];
    if (path === undefined || actions === undefined) return undefined;
    const all = actionsOf(actions);
    const name = nameOf(path, shape);
    if (this.#created.has(name) && all.every((action) => NEW_TABLE_ACTION.test(action) && !this.#refersToOld(shape, action, name))) return 'fine';
    const unknown = all.find((action) => !CONTRACT_ACTION.test(action));
    if (unknown !== undefined) return { problem: `changes a table in a way this check does not know: ${unknown}`, always: true };
    const disturbing = all.find((action) => !ADD_COLUMN.test(action) && !LOOSEN_COLUMN.test(action));
    if (disturbing === undefined) return 'fine';
    const words = disturbing.replace(/"(\d+)"/g, (_, index: string) => `"${(shape.tokens[Number(index)] as Token).value}"`);
    return { problem: `"${words}" can disturb the release that is still running; a new column must be nullable or have a constant default` };
  }

  #harmless({ text }: Shape): 'fine' | undefined {
    if (pattern(`^SELECT ${LITERAL}(?: , ${LITERAL})*$`).test(text)) return 'fine';
    const values = pattern(`^INSERT INTO ${PATH}(?: \\( [^()]* \\))? VALUES (.+)$`).exec(text)?.[1];
    return values !== undefined && !/\b(?:SELECT|UPDATE|RETURNING)\b/.test(values) ? 'fine' : undefined;
  }
}

export interface OnlineIndex {
  readonly name: string;
  readonly action: 'create' | 'drop';
  /** Of an index to create, as written: its table, and everything after it. */
  readonly table: string;
  readonly unique: boolean;
  readonly rest: string;
}

/** The single statement that a migration outside a transaction may hold. Both forms can be repeated after a failure. */
function onlineIndex(sql: string, statements: readonly Statement[], dialect: SqlDialect): OnlineIndex | string {
  if (dialect !== 'postgres') return '"-- transaction: none" is only for PostgreSQL';
  const { tokens = [] } = statements[0] ?? {};
  const shape = shapeOf(tokens);
  const [, unique, concurrently, created] = CREATE_INDEX.exec(shape.text) ?? [];
  const [, ifExists, dropped] = DROP_INDEX.exec(shape.text) ?? [];
  if (statements.length === 1 && concurrently && created) {
    const isWord = (token: Token | undefined, word: string): boolean => token?.kind === 'word' && token.value.toUpperCase() === word;
    const on = tokens.findIndex((token) => isWord(token, 'ON')) + 1;
    const from = isWord(tokens[on], 'ONLY') ? on + 1 : on;
    let to = from;
    while (tokens[to + 1]?.value === '.' && tokens[to + 1]?.kind === 'symbol') to += 2;
    const [first, last, end] = [tokens[from], tokens[to], tokens.at(-1)] as [Token, Token, Token];
    return { name: nameOf(created, shape), action: 'create', table: sql.slice(first.start, last.end), unique: unique !== undefined, rest: sql.slice(last.end, end.end) };
  }
  if (statements.length === 1 && ifExists && dropped) return { name: nameOf(dropped, shape), action: 'drop', table: '', unique: false, rest: '' };
  return 'without a transaction a file may hold one CREATE INDEX CONCURRENTLY <name> or one DROP INDEX CONCURRENTLY IF EXISTS <name>, and nothing else';
}

export interface Checked {
  readonly problem?: string;
  readonly index?: OnlineIndex;
  /** A statement was let through by `-- accept:` that can disturb the release that is still running, whatever the file says of its phase. */
  readonly disturbs?: boolean;
  /** The statements as written, to run and count one by one. */
  readonly statements: readonly string[];
}

/** Throws `UnreadableSql` for text it cannot tokenize. */
export function checkMigration(sql: string, dialect: SqlDialect, phase: 'expand' | 'contract', inTransaction: boolean): Checked {
  const parsed = statementsOf(tokenize(sql, dialect), dialect);
  const statements = parsed.map(({ tokens }) => sql.slice(tokens[0]?.start, tokens.at(-1)?.end));
  const index = inTransaction ? undefined : onlineIndex(sql, parsed, dialect);
  if (typeof index === 'string') return { problem: index, statements };
  const judge = new Judge(dialect, inTransaction);
  let disturbs = false;
  for (const [position, statement] of parsed.entries()) {
    const objection = judge.objection(statement);
    if (!objection || (phase === 'contract' && !objection.always)) continue;
    if (statement.remarks.some((remark) => ACCEPT.test(remark))) {
      disturbs ||= !objection.always || !ONLY_NEW.test(shapeOf(statement.tokens).text);
      continue;
    }
    const way = objection.always ? '' : 'move it to a contract migration in a later release than the code that stops using it, or ';
    return { problem: `statement ${position + 1} ${objection.problem}; ${way}put "-- accept: <reason>" on the line above it`, statements };
  }
  return { statements, disturbs, ...(index && { index }) };
}
