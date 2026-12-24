/** A small SQL tokenizer: enough to know what is code, what is text and what is a comment. */
export type SqlDialect = 'sqlite' | 'postgres';

export interface Token {
  /** `text` is a string literal of any form, `name` a quoted identifier. */
  readonly kind: 'word' | 'name' | 'text' | 'number' | 'symbol' | 'comment';
  /** Words as written; names and texts without their quotes; comments with their marks. */
  readonly value: string;
  /** Whether only blanks stand before it on its line. */
  readonly startsLine: boolean;
  /** Where it stands in the text: `start <= offset < end`. */
  readonly start: number;
  readonly end: number;
}

export class UnreadableSql extends Error {}

/** As both scanners have it: every character beyond ASCII belongs to a word. */
const WORD = /[A-Za-z_\u0080-\u{10ffff}][\w$\u0080-\u{10ffff}]*/uy;
const NUMBER = /\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\u{10ffff}][\w\u0080-\u{10ffff}]*)?\$/uy;
/** PostgreSQL ends a line, and with it a comment, at either character; SQLite only at the first. */
const LINE_COMMENT = { postgres: /[^\n\r]*/y, sqlite: /[^\n]*/y };
/** What an editor does not show, or shows as something else, and a database may read in its own way. */
const DECEPTIVE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{fffd}]|(?! )\p{Zs}/u;
const HARMLESS_CONTROL = /[\t\n\r]/g;

class Reader {
  at = 0;
  constructor(
    readonly sql: string,
    readonly dialect: SqlDialect,
  ) {}

  take(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.sql)?.[0];
    this.at += found?.length ?? 0;
    return found;
  }

  /** The text up to a closing mark that is not doubled. `escapes`: a backslash also escapes. */
  quoted(close: string, escapes = false): string {
    let value = '';
    for (this.at += 1; this.at < this.sql.length; this.at += 1) {
      const char = this.sql[this.at] as string;
      if (escapes && char === '\\') {
        this.at += 1;
        value += this.sql[this.at] ?? '';
      } else if (char !== close) value += char;
      else if (close !== ']' && this.sql[this.at + 1] === close) {
        this.at += 1;
        value += char;
      } else {
        this.at += 1;
        return value;
      }
    }
    throw new UnreadableSql(`a ${close} is never closed`);
  }

  until(mark: string): string {
    const end = this.sql.indexOf(mark, this.at);
    if (end < 0) throw new UnreadableSql(`${mark} is missing`);
    const value = this.sql.slice(this.at, end);
    this.at = end + mark.length;
    return value;
  }

  /** PostgreSQL nests block comments; SQLite ends them at the first mark. */
  blockComment(): string {
    const start = this.at;
    let depth = 0;
    do {
      if (this.at >= this.sql.length) throw new UnreadableSql('a block comment is never closed');
      const pair = this.sql.slice(this.at, this.at + 2);
      if (pair === '/*' && (depth === 0 || this.dialect === 'postgres')) depth += 1;
      else if (pair === '*/') depth -= 1;
      else this.at -= 1;
      this.at += 2;
    } while (depth > 0);
    return this.sql.slice(start, this.at);
  }

  next(): Pick<Token, 'kind' | 'value'> {
    const { sql, dialect } = this;
    const [char, pair] = [sql[this.at] as string, sql.slice(this.at, this.at + 2)];
    if (pair === '--') return { kind: 'comment', value: this.take(LINE_COMMENT[dialect]) as string };
    if (pair === '/*') return { kind: 'comment', value: this.blockComment() };
    if (char === "'") return { kind: 'text', value: this.quoted("'") };
    if (char === '"') return { kind: 'name', value: this.quoted('"') };
    if (dialect === 'sqlite' && char === '`') return { kind: 'name', value: this.quoted('`') };
    if (dialect === 'sqlite' && char === '[') return { kind: 'name', value: this.quoted(']') };
    if (dialect === 'postgres' && /^e'/i.test(pair)) {
      this.at += 1;
      return { kind: 'text', value: this.quoted("'", true) };
    }
    const tag = dialect === 'postgres' ? this.take(DOLLAR_TAG) : undefined;
    if (tag !== undefined) return { kind: 'text', value: this.until(tag) };
    const word = this.take(WORD);
    if (word !== undefined) return { kind: 'word', value: word };
    const number = this.take(NUMBER);
    if (number !== undefined) return { kind: 'number', value: number };
    this.at += 1;
    return { kind: 'symbol', value: char };
  }
}

/** The code of a statement, a comment or a quoted name must look like what it is. In literals anything goes. */
function refuseDeceptive(written: string, dialect: SqlDialect): void {
  const found = DECEPTIVE.exec(written.replace(HARMLESS_CONTROL, ''))?.[0] ?? (dialect === 'sqlite' && /\r(?!\n)/.test(written) ? '\r' : undefined);
  if (found) throw new UnreadableSql(`the character U+${(found.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')} is only allowed in a string literal`);
}

/** Throws `UnreadableSql` when a quote or comment is never closed, and for text that people and databases could read differently. */
export function tokenize(sql: string, dialect: SqlDialect): Token[] {
  const reader = new Reader(sql, dialect);
  const tokens: Token[] = [];
  let last: Token | undefined;
  for (;;) {
    const blanks = reader.take(/\s*/y) as string;
    refuseDeceptive(blanks, dialect);
    if (reader.at >= sql.length) return tokens;
    const start = reader.at;
    const read = reader.next();
    const written = sql.slice(start, reader.at);
    if (read.kind !== 'text') refuseDeceptive(written, dialect);
    const token = { ...read, startsLine: /[\n\r]/.test(blanks) || start === blanks.length, start, end: reader.at };
    // PostgreSQL joins them into one, and a backslash in the second then means what it means in the first.
    if (last?.kind === 'text' && written.startsWith("'")) throw new UnreadableSql('a string literal follows another directly');
    if (token.kind !== 'comment') last = token;
    tokens.push(token);
  }
}

export interface Statement {
  readonly tokens: readonly Token[];
  /** The comments between the previous statement and this one, each on lines of its own. */
  readonly remarks: readonly string[];
}

/** Statements whose body contains semicolons of its own. Everywhere else a semicolon ends the statement. */
const WITH_BODY = { sqlite: /^CREATE (?:TEMP |TEMPORARY )?TRIGGER /, postgres: /^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE) .* BEGIN ATOMIC / };

/** Whether the semicolon after these tokens is one inside a body, which ends with `; END`. */
function isInBody(tokens: readonly Token[], dialect: SqlDialect): boolean {
  const code = (some: readonly Token[]): string => some.map(({ kind, value }) => (kind === 'word' ? value.toUpperCase() : kind === 'symbol' ? value : '?')).join(' ');
  return WITH_BODY[dialect].test(code(tokens)) && code(tokens.slice(-2)) !== '; END';
}

export function statementsOf(tokens: readonly Token[], dialect: SqlDialect): Statement[] {
  const statements: Statement[] = [];
  let [current, remarks]: [Token[], string[]] = [[], []];
  const end = (): void => {
    if (current.length > 0) statements.push({ tokens: current, remarks });
    [current, remarks] = [[], []];
  };
  for (const token of tokens) {
    if (token.kind === 'comment') {
      if (current.length === 0 && token.startsLine) remarks.push(token.value);
    } else if (token.kind === 'symbol' && token.value === ';' && !isInBody(current, dialect)) end();
    else current.push(token);
  }
  end();
  return statements;
}
